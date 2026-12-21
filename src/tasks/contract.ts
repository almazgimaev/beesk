import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { TASK_COLORS, THREAD_ID } from "./palette";

export const taskColorSchema = z.enum(TASK_COLORS);

export const tasksRpcContract = defineRpcContract({
  // Keyed, read-only: one batched request for every row and fence on screen.
  getTaskColors: {
    input: z.object({ keys: z.array(z.string()) }),
    output: z.record(z.string(), z.object({ color: taskColorSchema, archived: z.boolean().optional() }).nullable()),
  },
  // Give a thread a colour if it has none yet. A ```task block calls this only
  // when the message's thread is the task thread's parent.
  claimTaskColor: {
    input: z.object({ threadId: z.string().regex(THREAD_ID) }).strict(),
    output: z.object({ color: taskColorSchema }),
  },
});
