import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

import { HANDOFF_NOTE_MAX_LENGTH, INSTRUCTIONS_MAX_LENGTH } from "./control";
import { GROUP_LABEL_MAX_LENGTH, TASK_GROUPS } from "./groups";

const taskGroupSchema = z.enum(TASK_GROUPS);
const labelSchema = z.string().trim().min(1).max(GROUP_LABEL_MAX_LENGTH);

export const dispatcherGroupsSchema = z.object({
  /** The thread the user chose as the dispatcher, or null. */
  thread: z.string().nullable(),
  /** Explicit group per child thread; children missing here use `defaultGroup`. */
  categories: z.record(z.string(), taskGroupSchema),
  labels: z.object({ work: labelSchema, personal: labelSchema }).strict(),
  defaultGroup: taskGroupSchema,
});
export type DispatcherGroups = z.infer<typeof dispatcherGroupsSchema>;

const idSchema = z.string().trim().min(1).max(200);

export const dispatcherControlSchema = z
  .object({
    rotationEnabled: z.boolean(),
    rotationThresholdTokens: z.number().int().min(1000).max(10_000_000).nullable(),
    rotationProvider: idSchema.nullable(),
    rotationModel: idSchema.nullable(),
    handoffNote: z.string().max(HANDOFF_NOTE_MAX_LENGTH),
    autoCompactChildren: z.boolean(),
    remindersEnabled: z.boolean(),
    reminderDelayMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60),
    desktopNotifications: z.boolean(),
    dispatcherInstructions: z.string().trim().min(1).max(INSTRUCTIONS_MAX_LENGTH).nullable(),
    childInstructions: z.string().trim().min(1).max(INSTRUCTIONS_MAX_LENGTH).nullable(),
  })
  .strict();
export type DispatcherControlValues = z.infer<typeof dispatcherControlSchema>;

/** `enabled` is false until the user chooses a dispatcher; every other field is then a neutral value. */
const controlStateSchema = z.object({ enabled: z.boolean(), settings: dispatcherControlSchema });
const messageSchema = z.object({ enabled: z.boolean(), message: z.string() });

export const dispatcherRpcContract = defineRpcContract({
  // Nullish input: callers may pass `{}`, `null` or nothing.
  getDispatcherGroups: { input: z.object({}).nullish(), output: dispatcherGroupsSchema },
  setDispatcher: {
    input: z.object({ threadId: z.string().trim().min(1).nullable() }).strict(),
    output: dispatcherGroupsSchema,
  },
  /** Idempotent first-run setup: create and choose the "Beesk" dispatcher thread once, when none exists. */
  ensureDispatcher: {
    input: z.object({}).nullish(),
    output: z.object({ created: z.boolean(), thread: z.string().nullable() }),
  },
  setTaskGroup: {
    input: z.object({ threadId: z.string().trim().min(1), group: taskGroupSchema.nullable() }).strict(),
    output: dispatcherGroupsSchema,
  },
  updateDispatcherSettings: {
    input: z
      .object({
        labels: z
          .object({ work: labelSchema, personal: labelSchema })
          .strict()
          .refine((labels) => labels.work.toLowerCase() !== labels.personal.toLowerCase(), {
            message: "The two group names must differ (ignoring case)",
          })
          .optional(),
        defaultGroup: taskGroupSchema.optional(),
      })
      .strict(),
    output: dispatcherGroupsSchema,
  },
  getDispatcherControl: { input: z.object({}).nullish(), output: controlStateSchema },
  updateDispatcherControl: { input: dispatcherControlSchema.partial(), output: controlStateSchema },
  dispatcherRoute: {
    input: z.object({}).nullish(),
    output: z.object({ enabled: z.boolean(), thread: z.string().nullable(), offered: z.boolean() }),
  },
  dispatcherOverview: {
    input: z.object({}).nullish(),
    output: z.object({
      enabled: z.boolean(),
      thread: z.string().nullable(),
      phase: z.string(),
      notice: z.string(),
      pending: z.number(),
      usedTokens: z.number().nullable(),
      limit: z.number(),
    }),
  },
  dispatcherChoice: {
    input: z.object({ thread: z.string().trim().min(1), action: z.enum(["transfer", "later"]) }).strict(),
    output: messageSchema,
  },
});
