import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { type Assignment, type Assignments, holderOf, pickColor } from "./assignments";
import { taskColorSchema, tasksRpcContract } from "./contract";
import {
  KV_ARCHIVE,
  KV_ASSIGNMENTS,
  type ColorEntry,
  TASKS_TAG,
  TASK_COLORS,
  TASK_COLOR_NAMES,
  THREAD_ID,
  type TaskColor,
} from "./palette";

type Archive = Record<string, TaskColor>;

class ColorTaken extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAssignments(raw: unknown): Assignments {
  const out: Assignments = {};
  if (!isRecord(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const color = taskColorSchema.safeParse(value.color);
    if (color.success) {
      out[id] = { color: color.data, assignedAt: typeof value.assignedAt === "string" ? value.assignedAt : "" };
    }
  }
  return out;
}

function parseArchive(raw: unknown): Archive {
  const out: Archive = {};
  if (!isRecord(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    const color = taskColorSchema.safeParse(value);
    if (color.success) out[id] = color.data;
  }
  return out;
}

/**
 * Task colours: one kv map thread -> colour, plus an archive of released
 * colours that only paints old ```task blocks. Every read-modify-write runs one
 * at a time, so two claims at once cannot take the same colour.
 */
function createTaskColorStore(bb: BbPluginApi) {
  const readAssignments = async () => parseAssignments(await bb.storage.kv.get(KV_ASSIGNMENTS));
  const readArchive = async () => parseArchive(await bb.storage.kv.get(KV_ARCHIVE));
  const writeAssignments = (all: Assignments) => bb.storage.kv.set(KV_ASSIGNMENTS, all);
  const writeArchive = (archive: Archive) => bb.storage.kv.set(KV_ARCHIVE, archive);
  const changed = () => bb.rpc.experimental_invalidate([TASKS_TAG]);

  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  async function archiveAll(entries: Assignments): Promise<void> {
    if (Object.keys(entries).length === 0) return;
    const archive = await readArchive();
    for (const [id, entry] of Object.entries(entries)) archive[id] = entry.color;
    await writeArchive(archive);
  }

  async function unarchive(id: string): Promise<void> {
    const archive = await readArchive();
    if (id in archive) {
      delete archive[id];
      await writeArchive(archive);
    }
  }

  const store = {
    list: readAssignments,
    archive: readArchive,

    colors: async (keys: readonly string[]): Promise<Record<string, ColorEntry | null>> => {
      const [all, archive] = await Promise.all([readAssignments(), readArchive()]);
      const out: Record<string, ColorEntry | null> = {};
      for (const key of keys) {
        const entry = all[key];
        const old = archive[key];
        out[key] = entry ? { color: entry.color } : old ? { color: old, archived: true } : null;
      }
      return out;
    },

    /** Grant `color` (or the least-used one) unless the thread already has one; an explicit colour may be refused. */
    assign: (threadId: string, color?: TaskColor): Promise<Assignment> =>
      serial(async () => {
        const [all, archive] = await Promise.all([readAssignments(), readArchive()]);
        const existing = all[threadId];
        if (color === undefined && existing) return existing;
        if (color !== undefined && existing?.color === color) return existing;
        if (color !== undefined) {
          const holder = holderOf(all, color, threadId);
          if (holder) throw new ColorTaken(`${color} ${TASK_COLOR_NAMES[color]} is already used by ${holder}`);
        }
        if (!existing && Object.keys(all).length >= MAX_ASSIGNMENTS) {
          throw new Error(
            `Too many task colours (${MAX_ASSIGNMENTS}); run "bb beesk tasks reset" or forget old threads`,
          );
        }
        const next: Assignment = { color: color ?? pickColor(all, archive), assignedAt: new Date().toISOString() };
        all[threadId] = next;
        await unarchive(threadId);
        await writeAssignments(all);
        changed();
        return next;
      }),

    /** Free the colour for new tasks; old blocks keep painting it from the archive. */
    release: (threadId: string): Promise<boolean> =>
      serial(async () => {
        const all = await readAssignments();
        const entry = all[threadId];
        if (!entry) return false;
        await archiveAll({ [threadId]: entry });
        delete all[threadId];
        await writeAssignments(all);
        changed();
        return true;
      }),

    /** Drop the colour and the archive entry: old blocks lose their colour too. */
    forget: (threadId: string): Promise<boolean> =>
      serial(async () => {
        const [all, archive] = await Promise.all([readAssignments(), readArchive()]);
        const had = threadId in all || threadId in archive;
        if (!had) return false;
        delete all[threadId];
        delete archive[threadId];
        await writeAssignments(all);
        await writeArchive(archive);
        changed();
        return true;
      }),

    /**
     * Merge colours in bulk (the migration importer). `merge` gets the stored kv values and returns the ones to
     * replace; the read, the merge and the write run as one step of the queue, so no claim or release slips between.
     */
    importMerge: (
      merge: (current: { assignments: unknown; archive: unknown }) => { assignments?: unknown; archive?: unknown },
    ): Promise<void> =>
      serial(async () => {
        const [assignments, archive] = await Promise.all([
          bb.storage.kv.get(KV_ASSIGNMENTS),
          bb.storage.kv.get(KV_ARCHIVE),
        ]);
        const next = merge({ assignments, archive });
        if (next.assignments !== undefined) await bb.storage.kv.set(KV_ASSIGNMENTS, next.assignments as never);
        if (next.archive !== undefined) await bb.storage.kv.set(KV_ARCHIVE, next.archive as never);
        if (next.assignments !== undefined || next.archive !== undefined) changed();
      }),

    /** Release every colour. */
    reset: (): Promise<number> =>
      serial(async () => {
        const all = await readAssignments();
        const count = Object.keys(all).length;
        await archiveAll(all);
        await writeAssignments({});
        changed();
        return count;
      }),
  };
  return store;
}

const LIST_DEFAULT_LIMIT = 100;
const LIST_MAX_LIMIT = 500;
/** Keeps the kv value well under its 256KB cap. */
const MAX_ASSIGNMENTS = 2000;

function threadIdArgument(value: string): string {
  const id = value.trim();
  if (!THREAD_ID.test(id)) {
    throw new PluginCliError(`'${value}' is not a thread id`, {
      code: "invalid_value",
      hint: "Thread ids look like thr_abc123.",
    });
  }
  return id;
}

/** Task colour RPC handlers, `bb beesk tasks` CLI commands and the thread-deleted hook, ready to merge into Beesk's server. */
export function createTasksServer(bb: BbPluginApi) {
  const store = createTaskColorStore(bb);

  const handlers: PluginRpcHandlers<typeof tasksRpcContract> = {
    getTaskColors: ({ keys }) => store.colors(keys),
    claimTaskColor: async ({ threadId }) => ({ color: (await store.assign(threadId)).color }),
  };

  const cliCommands = {
    "tasks list": cliCommand({
      summary: "Show which colour each task thread has",
      options: {
        archive: { type: "boolean", description: "Show released colours (they still paint old task blocks) instead" },
        limit: {
          type: "integer",
          min: 1,
          max: LIST_MAX_LIMIT,
          default: LIST_DEFAULT_LIMIT,
          description: `Entries per page, ordered by thread id; 1-${LIST_MAX_LIMIT}`,
        },
        offset: {
          type: "integer",
          min: 0,
          max: 1_000_000,
          default: 0,
          description: "Skip this many entries; the output names the next page's offset",
        },
        json: {
          type: "boolean",
          description: "Emit JSON: { entries: { <thread>: { color, assignedAt? } }, total, offset, nextOffset }",
        },
      },
      async run({ options }) {
        const source: Record<string, { color: TaskColor; assignedAt?: string }> = options.archive
          ? Object.fromEntries(Object.entries(await store.archive()).map(([id, color]) => [id, { color }]))
          : await store.list();
        const ids = Object.keys(source).sort();
        const total = ids.length;
        const { offset } = options;
        const page = ids.slice(offset, offset + options.limit);
        const nextOffset = offset + page.length < total ? offset + page.length : null;
        if (options.json) {
          const entries = Object.fromEntries(page.map((id) => [id, source[id]]));
          return { exitCode: 0, stdout: `${JSON.stringify({ entries, total, offset, nextOffset })}\n` };
        }
        if (total === 0) return { exitCode: 0, stdout: options.archive ? "No released colours\n" : "No colours yet\n" };
        if (page.length === 0) return { exitCode: 0, stdout: `No entries at offset ${offset}; ${total} in all\n` };
        const lines = page.map((id) => {
          const color = source[id]?.color ?? TASK_COLORS[0];
          return `${color}  ${TASK_COLOR_NAMES[color]}\t${id}`;
        });
        const footer =
          nextOffset === null
            ? offset > 0
              ? `Showing ${offset + 1}-${offset + page.length} of ${total}`
              : ""
            : `Showing ${offset + 1}-${offset + page.length} of ${total}; next page: --offset ${nextOffset}`;
        return { exitCode: 0, stdout: `${[...lines, ...(footer ? [footer] : [])].join("\n")}\n` };
      },
    }),
    "tasks assign": cliCommand({
      summary: "Give a thread a colour; a free one when none is named",
      positionals: [
        { name: "thread", required: true, description: "Task thread id" },
        { name: "color", description: `One of ${TASK_COLORS.join(", ")}` },
      ],
      options: { json: { type: "boolean", description: "Emit JSON: { color, assignedAt }" } },
      async run({ positionals, options }) {
        const id = threadIdArgument(positionals.thread);
        const named = positionals.color === undefined ? undefined : taskColorSchema.safeParse(positionals.color.trim());
        if (named && !named.success) {
          throw new PluginCliError(`'${positionals.color}' is not a colour`, {
            code: "invalid_value",
            hint: `Use ${TASK_COLORS.join(", ")}.`,
          });
        }
        let assignment: Assignment;
        try {
          assignment = await store.assign(id, named?.data);
        } catch (error) {
          if (error instanceof ColorTaken) {
            throw new PluginCliError(error.message, {
              code: "color_taken",
              hint: "Release that thread's colour first.",
            });
          }
          throw error;
        }
        const text = `${id} -> ${assignment.color} ${TASK_COLOR_NAMES[assignment.color]}`;
        return { exitCode: 0, stdout: options.json ? `${JSON.stringify(assignment)}\n` : `${text}\n` };
      },
    }),
    "tasks release": cliCommand({
      summary: "Free a thread's colour for new tasks; old task blocks keep it",
      positionals: [{ name: "thread", required: true, description: "Task thread id" }],
      async run({ positionals }) {
        const id = threadIdArgument(positionals.thread);
        return { exitCode: 0, stdout: `${(await store.release(id)) ? `Released ${id}` : `${id} had no colour`}\n` };
      },
    }),
    "tasks forget": cliCommand({
      summary: "Drop a thread's colour and its archive entry; old task blocks lose the colour",
      positionals: [{ name: "thread", required: true, description: "Task thread id" }],
      async run({ positionals }) {
        const id = threadIdArgument(positionals.thread);
        return {
          exitCode: 0,
          stdout: `${(await store.forget(id)) ? `Forgot ${id} (colour and archive)` : `${id} had no colour or archive entry`}\n`,
        };
      },
    }),
    "tasks reset": cliCommand({
      summary: "Release every colour; old task blocks keep theirs",
      async run() {
        const count = await store.reset();
        return { exitCode: 0, stdout: `Released ${count} colour${count === 1 ? "" : "s"} (old blocks keep theirs)\n` };
      },
    }),
  };

  return {
    contract: tasksRpcContract,
    handlers,
    cliCommands,
    /** A deleted thread no longer needs a colour; this also keeps the kv maps small. */
    /** For the thread.deleted hook (wired at merge). Never throws: a failed cleanup must not break the caller. */
    importMerge: store.importMerge,
    forgetThread: (threadId: string): Promise<void> =>
      store.forget(threadId).then(
        () => undefined,
        () => undefined,
      ),
  };
}
