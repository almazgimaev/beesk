import { defineCli, experimental_BbHttpError as BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { createFakePluginHost } from "../sidebar/test-server";
import type { DispatcherControl } from "./control";
import { createDispatcherServer } from "./server-dispatcher";
import { DISPATCHER_MIGRATIONS } from "./store";

type Thread = ReturnType<typeof makeThreadResponse>;
export const SOURCE = "thr_source";
export const NEXT = "thr_next";

interface FixtureOptions {
  /** Choose the source as dispatcher before the test starts. Default true. */
  chosen?: boolean;
  control?: Partial<DispatcherControl>;
  used?: number | null;
  window?: number;
  providerId?: string;
  model?: string;
  /** Projects the host reports; default one project, `proj`. */
  projects?: Array<{ id: string }>;
  pushRpc?: (input: unknown) => Promise<unknown>;
}

/**
 * A dispatcher module on a fake host. Threads are plain objects the tests mutate; `harness` records
 * realtime notices and plugin RPC calls so tests can prove what did and did not happen.
 */
export async function dispatcherFixture(options: FixtureOptions = {}) {
  const source: Thread = makeThreadResponse({
    id: SOURCE,
    title: "Main dispatcher",
    status: "idle",
    pinnedAt: 1,
    archivedAt: null,
    queuedMessageCount: 0,
    projectId: "proj",
    environmentId: "env",
    providerId: options.providerId ?? "prov-a",
    visibility: "visible",
  });
  const candidate: Thread = makeThreadResponse({
    id: NEXT,
    status: "active",
    pinnedAt: null,
    projectId: "proj",
    environmentId: "env",
    providerId: options.providerId ?? "prov-a",
  });
  const children: Thread[] = [];
  const state = {
    used: options.used === undefined ? 0 : options.used,
    window: options.window ?? 1_000_000,
    blockedChild: undefined as string | undefined,
    outline: [{ role: "user", preview: "Agreed on the schedule", messageSeq: 51 }],
    answer: "",
    listRows: [] as Array<Record<string, unknown>>,
    ancestors: [] as string[],
    /** Holds `spawn` open until resolved, to interleave other calls with a handoff step. */
    spawnGate: null as Promise<void> | null,
    /** `lost`: spawn rejects and nothing exists. `committed`: spawn rejects but the chat was created. */
    spawnError: null as "lost" | "committed" | null,
    /** Other chats of this plugin listed before the candidate (to test paging). */
    filler: 0,
    updates: 0,
    onChildUpdate: null as (() => void) | null,
    /** Children keep being listed under the old parent after they moved. */
    sticky: false,
    /** Every list of children returns one more, never-ending child. */
    endless: false,
    hidden: new Set<string>(),
    /** Threads bb reports as deleted (404 on get). */
    gone: new Set<string>(),
  };
  const spawns: Array<Record<string, any>> = [];
  const messages: Array<[string, string]> = [];
  const compactions: string[] = [];
  const pushCalls: unknown[] = [];
  const opened: number[] = [];
  const pins: string[] = [];

  const byId = (id: string): Thread =>
    id === SOURCE ? source : (children.find((child) => child.id === id) ?? (id === NEXT ? candidate : source));
  const threads = {
    get: async ({ threadId }: { threadId: string }) => {
      if (state.gone.has(threadId)) {
        throw new BbHttpError({ body: null, code: "thread_not_found", message: "no such thread", status: 404 });
      }
      return byId(threadId);
    },
    defaultExecutionOptions: async () => ({
      model: options.model ?? "model-a",
      permissionMode: "auto",
      serviceTier: "default",
      reasoningLevel: "high",
    }),
    conversationOutline: async () => ({ items: state.outline }),
    spawn: async (args: Record<string, any>) => {
      spawns.push(args);
      await state.spawnGate;
      if (state.spawnError) {
        if (state.spawnError === "committed") candidate.title = args.title;
        throw new Error("simulated spawn rejection");
      }
      candidate.title = args.title;
      return candidate;
    },
    context: async () => ({
      usage: state.used === null ? null : { usedTokens: state.used, modelContextWindow: state.window },
    }),
    compact: async ({ threadId }: { threadId: string }) => {
      compactions.push(threadId);
    },
    experimental_listAncestors: async ({ threadIds }: { threadIds: string[] }) => ({
      threads: threadIds.map((threadId) => ({ threadId, ancestorIds: state.ancestors })),
    }),
    send: async (message: { threadId: string; input: Array<{ text: string }> }) => {
      messages.push([message.threadId, message.input[0]?.text ?? ""]);
    },
    pin: async ({ threadId }: { threadId: string }) => {
      pins.push(threadId);
      byId(threadId).pinnedAt = 2;
      return byId(threadId);
    },
    unpin: async () => {
      source.pinnedAt = null;
      return source;
    },
    update: async ({
      threadId,
      parentThreadId,
      title,
    }: {
      threadId: string;
      parentThreadId?: string;
      title?: string;
    }) => {
      if (title !== undefined) {
        byId(threadId).title = title;
        return byId(threadId);
      }
      if (threadId === state.blockedChild) throw new Error("simulated interruption");
      state.updates += 1;
      state.onChildUpdate?.();
      if (state.endless) return { parentThreadId } as never;
      const child = children.find((row) => row.id === threadId);
      if (!child) throw new Error("unknown child");
      child.parentThreadId = parentThreadId as string;
      return child;
    },
    list: async (args: {
      parentThreadId?: string;
      threadIds?: string[];
      originPluginId?: string;
      limit: number;
      offset?: number;
    }) => {
      if (args.threadIds) return state.listRows.filter((row) => args.threadIds?.includes(row.id as string));
      if (args.parentThreadId && state.endless)
        return [{ id: `endless-${state.updates}`, parentThreadId: args.parentThreadId }];
      if (args.parentThreadId) {
        return children
          .filter(
            (row) =>
              (state.sticky || row.parentThreadId === args.parentThreadId) &&
              !row.archivedAt &&
              !state.hidden.has(row.id),
          )
          .slice(args.offset ?? 0, (args.offset ?? 0) + args.limit);
      }
      const all = [
        ...Array.from({ length: state.filler }, (_, i) => ({ id: `filler-${i}`, title: `Other ${i}` })),
        ...(state.spawnError === "lost" ? [] : [candidate]),
      ];
      return all.slice(args.offset ?? 0, (args.offset ?? 0) + args.limit);
    },
    output: async () => ({ output: state.answer }),
    open: async () => {
      opened.push(1);
      return { delivered: true };
    },
  };

  const { bb, harness } = createFakePluginHost({
    pluginId: "beesk",
    agentSkillIds: ["beesk"],
    sdk: {
      threads: threads as never,
      projects: { list: async () => options.projects ?? [{ id: "proj" }] } as never,
      plugins: {
        callRpc: async (call: { input: unknown }) => {
          pushCalls.push(call);
          if (options.pushRpc) return options.pushRpc(call.input);
          return { ok: true, channels: ["desktop"] };
        },
      } as never,
    },
  });

  let current!: ReturnType<typeof createDispatcherServer>;
  const install = (host: BbPluginApi) => {
    const db = host.storage.database();
    host.storage.migrate(db, DISPATCHER_MIGRATIONS);
    current = createDispatcherServer(host, db);
    host.rpc.register(current.contract, current.handlers as never);
    host.cli.register(defineCli({ name: "beesk", summary: "test", commands: current.cliCommands }));
  };
  install(bb);

  let live = harness;
  let liveBb = bb;
  const fixture = {
    get dispatcher() {
      return current;
    },
    get harness() {
      return live;
    },
    get db() {
      return liveBb.storage.database();
    },
    opened,
    pins,
    source,
    candidate,
    children,
    state,
    spawns,
    messages,
    compactions,
    pushCalls,
    notices: () =>
      live.inspection.realtimeSignals
        .filter((signal) => signal.channel === "beesk-notice")
        .map((signal) => signal.payload as Record<string, any>),
    cli: (...argv: string[]) => live.behavior.runCli(["dispatcher", ...argv], { threadId: SOURCE }),
    rpc: (method: string, input?: unknown) => live.behavior.callRpc(method, input),
    idle: (thread: Thread, answer: string | null = null) =>
      live.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: answer }),
    emit: (event: string, payload: Record<string, unknown>) =>
      live.behavior.emitThreadEvent(event as never, payload as never),
    /** The new chat answers its handshake correctly. */
    ready() {
      candidate.status = "idle";
      state.answer = `Dispatcher ready ${String(candidate.title).split(" · ")[1]}`;
      return state.answer;
    },
    /** Reload the plugin like a restart: same database, fresh in-memory state. */
    async reload() {
      const next = await live.lifecycle.reload(async (host) => install(host));
      live = next.harness;
      liveBb = next.bb;
      return fixture;
    },
    async dispose() {
      await live.lifecycle.dispose();
    },
  };
  if (options.chosen !== false) await fixture.rpc("setDispatcher", { threadId: SOURCE });
  if (options.control) await fixture.rpc("updateDispatcherControl", options.control);
  return fixture;
}

export type DispatcherFixture = Awaited<ReturnType<typeof dispatcherFixture>>;
