import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { WORKER_COMPACT_TOKENS, DEFAULT_ROTATION_LIMIT, rotationThreshold } from "./control";
import { TASK_GROUPS, type TaskGroup } from "./groups";
import type { Reminders } from "./server-reminders";
import { DISABLED_MESSAGE, type Rotation } from "./server-rotation";
import { DispatcherInputError, type DispatcherStore } from "./store";

const SHOW_LINE_CAP = 200;

async function guarded<T>(run: () => Promise<T> | T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DispatcherInputError) throw new PluginCliError(error.message, { code: "invalid_value" });
    throw error;
  }
}

const jsonOption = { json: { type: "boolean", description: "Emit JSON" } } as const;
const line = (value: unknown) => `${JSON.stringify(value)}\n`;

/** Reject an absolute path, a `..` segment, a backslash or a control character. */
function isRelativeWorkspacePath(path: string): boolean {
  return (
    path.length > 0 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.split("/").includes("..") &&
    !/[\x00-\x1f]/.test(path)
  );
}

/** The `bb beesk dispatcher ...` commands. Output is bounded; JSON where an agent will parse it. */
export function createDispatcherCommands(deps: {
  bb: BbPluginApi;
  store: DispatcherStore;
  rotation: Rotation;
  reminders: Reminders;
  /** Set or clear the dispatcher through the rotation queue, then refresh timers and groups. */
  changeDispatcher: (threadId: string | null) => Promise<unknown>;
}) {
  const { bb, store, rotation, reminders } = deps;

  const caller = (threadId: string | undefined) => threadId ?? store.thread() ?? "";
  const reply = (message: string) => {
    if (message === DISABLED_MESSAGE) throw new PluginCliError(message, { code: "disabled" });
    return { exitCode: 0, stdout: `${message}\n` };
  };

  return {
    "dispatcher set": cliCommand({
      summary: "Choose the dispatcher thread: the one the Beesk tab and Go to Beesk open",
      positionals: [{ name: "thread", description: "Thread id; defaults to the calling thread" }],
      options: { ...jsonOption },
      async run({ positionals, options }, ctx) {
        const threadId = positionals.thread?.trim() || ctx.threadId;
        if (!threadId) {
          throw new PluginCliError("No thread given and no calling thread", {
            code: "missing_thread",
            hint: "bb beesk dispatcher set <thread-id>",
          });
        }
        const state = await guarded(() => deps.changeDispatcher(threadId));
        return { exitCode: 0, stdout: options.json ? line(state) : `dispatcher is now ${threadId}\n` };
      },
    }),
    "dispatcher clear": cliCommand({
      summary: "Unset the dispatcher; dispatcher control stops until another is chosen",
      async run() {
        await deps.changeDispatcher(null);
        return { exitCode: 0, stdout: "dispatcher cleared\n" };
      },
    }),
    "dispatcher show": cliCommand({
      summary:
        "Show the dispatcher, its group labels and explicit task groups (at most 200 lines); with a thread and a workspace-relative path, open that file in the thread's panel",
      positionals: [
        { name: "thread", description: "Thread whose workspace holds the file (with <path>)" },
        { name: "path", description: "Path relative to the thread's workspace" },
      ],
      options: { ...jsonOption },
      async run({ positionals, options }) {
        if (positionals.thread || positionals.path) {
          const threadId = positionals.thread?.trim();
          const path = positionals.path?.trim();
          if (!threadId || !path || !isRelativeWorkspacePath(path)) {
            throw new PluginCliError("Give a thread id and a path relative to its workspace", {
              code: "invalid_value",
              hint: "bb beesk dispatcher show <thread-id> <relative-path>",
            });
          }
          const result = await bb.sdk.threads.open({ threadId, file: { source: "workspace", path, lineNumber: null } });
          return { exitCode: result.delivered ? 0 : 1, stdout: line(result) };
        }
        const state = store.read();
        if (options.json) return { exitCode: 0, stdout: line(state) };
        const entries = Object.entries(state.categories);
        const shown = entries.slice(0, SHOW_LINE_CAP - 3).map(([id, group]) => `${id}\t${state.labels[group]}`);
        const lines = [
          `dispatcher: ${state.thread ?? "none"}`,
          `groups: ${state.labels.work} / ${state.labels.personal} (default: ${state.labels[state.defaultGroup]})`,
          ...shown,
        ];
        if (entries.length > shown.length) lines.push(`... ${entries.length - shown.length} more`);
        return { exitCode: 0, stdout: `${lines.join("\n")}\n` };
      },
    }),
    "dispatcher task-group": cliCommand({
      summary: "Put a direct child of the dispatcher in the Work or Personal group, or auto for the default",
      positionals: [
        { name: "child", required: true, description: "Child thread id" },
        { name: "group", required: true, description: `${TASK_GROUPS.join(" | ")} | auto` },
      ],
      async run({ positionals }) {
        const group = positionals.group.trim().toLowerCase();
        if (group !== "auto" && !(TASK_GROUPS as readonly string[]).includes(group)) {
          throw new PluginCliError(`Unknown group '${positionals.group}'`, {
            code: "invalid_value",
            hint: "Use work, personal or auto.",
          });
        }
        await guarded(() =>
          store.setTaskGroup(positionals.child.trim(), group === "auto" ? null : (group as TaskGroup)),
        );
        return { exitCode: 0, stdout: `${positionals.child} -> ${group}\n` };
      },
    }),
    "dispatcher transfer": cliCommand({
      summary:
        "Move the dispatcher into a fresh chat now (waits for the current chat to be idle). Optional provider and model for the new chat; the default is the current dispatcher's",
      positionals: [
        { name: "provider", description: "Provider id for the new chat (with <model>)" },
        { name: "model", description: "Model for the new chat" },
      ],
      async run({ positionals }, ctx) {
        const provider = positionals.provider?.trim();
        const model = positionals.model?.trim();
        if (Boolean(provider) !== Boolean(model)) {
          throw new PluginCliError("Give both a provider and a model, or neither", { code: "invalid_value" });
        }
        const target = provider && model ? { provider, model } : undefined;
        return reply(await rotation.choose(caller(ctx.threadId), "transfer", target));
      },
    }),
    "dispatcher later": cliCommand({
      summary: "Decline the transfer offer and stay in this chat",
      async run(_input, ctx) {
        return reply(await rotation.choose(caller(ctx.threadId), "later"));
      },
    }),
    "dispatcher cancel": cliCommand({
      summary: "Cancel a transfer that has been requested but has not started moving child threads",
      async run() {
        return reply(await rotation.cancel());
      },
    }),
    "dispatcher pending": cliCommand({
      summary: "List up to 30 reminders (threads waiting for you), newest first, with event ids for `ack`",
      options: { ...jsonOption },
      run() {
        return { exitCode: 0, stdout: line(reminders.pending()) };
      },
    }),
    "dispatcher ack": cliCommand({
      summary: "Close one reminder by its event id (see `pending`); other reminders stay",
      positionals: [{ name: "event-id", required: true, description: "Reminder id from `pending`" }],
      run({ positionals }) {
        const closed = reminders.ack(positionals["event-id"].trim());
        return { exitCode: 0, stdout: closed ? "Acknowledged.\n" : "The event is already closed.\n" };
      },
    }),
    "dispatcher unsent": cliCommand({
      summary: "Messages held during a transfer or whose delivery is unconfirmed (at most 50)",
      options: { ...jsonOption },
      run() {
        return { exitCode: 0, stdout: line(rotation.unsent()) };
      },
    }),
    "dispatcher status": cliCommand({
      summary: "The dispatcher, transfer phase, context use against the thresholds, and the reminder count (JSON)",
      options: { ...jsonOption },
      async run() {
        const route = rotation.route();
        const control = store.control();
        if (!route) {
          return { exitCode: 0, stdout: line({ enabled: false, dispatcher: null, pending: reminders.count() }) };
        }
        const { usage } = await bb.sdk.threads.context({ threadId: route.thread }).catch(() => ({ usage: null }));
        const window = usage?.modelContextWindow ?? null;
        return {
          exitCode: 0,
          stdout: line({
            enabled: rotation.enabled(),
            dispatcher: route.thread,
            phase: route.phase,
            notice: route.notice,
            usedTokens: usage?.usedTokens ?? null,
            window,
            dispatcherTokens: rotationThreshold(window, control.rotationThresholdTokens),
            limit: control.rotationThresholdTokens ?? DEFAULT_ROTATION_LIMIT,
            workerTokens: WORKER_COMPACT_TOKENS,
            fallbackMinutes: control.reminderDelayMinutes,
            pending: reminders.count(),
          }),
        };
      },
    }),
  };
}
