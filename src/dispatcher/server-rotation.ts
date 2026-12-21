import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Notifier } from "../notify/server-notify";
import { HANDOFF_TIMEOUT_MINUTES, rotationThreshold } from "./control";
import type { DispatcherStore } from "./store";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

type OfferState = "none" | "offered" | "later";
type Phase = "ready" | "requested" | "creating" | "checking" | "moving";
interface Route {
  thread: string;
  notice: OfferState;
  phase: Phase;
  ticket: string | null;
  candidate: string | null;
  started: number;
  sourceSeq: number | null;
}
interface RouteRow {
  notice: OfferState;
  phase: Phase;
  ticket: string | null;
  candidate: string | null;
  source_seq: number | null;
  started: number;
}

export const DISABLED_MESSAGE = "Dispatcher control is off. Choose a dispatcher first.";
const PREPARING_TITLE = "Dispatcher handoff";
const FALLBACK_TITLE = "Dispatcher";
const marker = (ticket: string) => `Dispatcher ready ${ticket}`;
const preparingTitle = (ticket: string) => `${PREPARING_TITLE} · ${ticket}`;

/**
 * Dispatcher rotation: when the dispatcher's context reaches a threshold, offer to continue in a fresh chat.
 * On request a new chat is created in the same workspace, must confirm it read the handoff, and only then do
 * the children, the pin and the dispatcher role move to it. Every step is persisted, so a restart resumes.
 * Nothing here calls a model on its own: the offer is a notice, and the move needs an explicit request.
 */
export function createRotation(deps: {
  bb: BbPluginApi;
  db: Db;
  store: DispatcherStore;
  notifier: Notifier;
  kick: () => void;
}) {
  const { bb, db, store, notifier, kick } = deps;
  const threads = bb.sdk.threads;

  const route = (): Route | null => {
    const thread = store.thread();
    if (thread === null) return null;
    const row = db.prepare(`SELECT * FROM beesk_route WHERE id = 1`).get() as RouteRow;
    return {
      thread,
      notice: row.notice,
      phase: row.phase,
      ticket: row.ticket,
      candidate: row.candidate,
      started: row.started,
      sourceSeq: row.source_seq,
    };
  };
  const enabled = () => store.thread() !== null && store.control().rotationEnabled;
  const setRoute = (sql: string, ...args: unknown[]) =>
    db.prepare(`UPDATE beesk_route SET ${sql} WHERE id = 1`).run(...args);

  const announce = (text: string, thread?: string) =>
    notifier
      .publish({ kind: "info", title: "Dispatcher", body: text, ...(thread ? { threadId: thread } : {}) })
      .catch(() => undefined);

  // Serialize route changes and deliveries across all clients.
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const running = tail.then(fn);
    tail = running.then(
      () => undefined,
      () => undefined,
    );
    return running;
  }

  const send = (threadId: string, text: string) =>
    threads.send({ threadId, mode: "steer-if-active", input: [{ type: "text", text, mentions: [] }] });

  async function flush() {
    const current = route();
    if (!current || current.phase !== "ready") return;
    const rows = db.prepare(`SELECT id, text FROM beesk_buffer WHERE sending = 0 ORDER BY id`).all() as Array<{
      id: number;
      text: string;
    }>;
    for (const row of rows) {
      db.prepare(`UPDATE beesk_buffer SET sending = 1 WHERE id = ?`).run(row.id);
      try {
        await send(current.thread, row.text);
        db.prepare(`DELETE FROM beesk_buffer WHERE id = ?`).run(row.id);
      } catch {
        await announce(
          "Delivery of one buffered message could not be confirmed. It is kept in `bb beesk dispatcher unsent`.",
        );
      }
    }
  }

  /** The ticket is over: its provider/model override must not outlive it. */
  const endTicket = () => db.prepare(`DELETE FROM beesk_route_target`).run();

  async function reset(text: string) {
    setRoute(`phase = 'ready', ticket = NULL, candidate = NULL`);
    endTicket();
    await announce(text);
    await flush();
  }

  const LOOKUP_PAGE = 100;
  const LOOKUP_PAGES = 10;

  /** The chat a handoff spawned, found by its ticket title; pages past the first 100 of this plugin's threads. */
  async function findByTicket(ticket: string): Promise<string | null> {
    for (let page = 0; page < LOOKUP_PAGES; page += 1) {
      const rows = await threads.list({ originPluginId: bb.pluginId, limit: LOOKUP_PAGE, offset: page * LOOKUP_PAGE });
      const found = rows.find((thread) => thread.title === preparingTitle(ticket));
      if (found) return found.id;
      if (rows.length < LOOKUP_PAGE) return null;
    }
    return null;
  }

  async function start(r: Route) {
    const old = await threads.get({ threadId: r.thread });
    if (old.status === "active" || old.status === "starting" || old.queuedMessageCount) return;
    if (old.status !== "idle" || !old.environmentId || old.archivedAt !== null) {
      return reset("A handoff is not possible right now. The dispatcher stays in the current chat.");
    }
    const [options, outline] = await Promise.all([
      threads.defaultExecutionOptions({ threadId: r.thread }),
      threads.conversationOutline({ threadId: r.thread }),
    ]);
    const target = db.prepare(`SELECT provider, model FROM beesk_route_target WHERE ticket = ?`).get(r.ticket) as
      | { provider: string; model: string }
      | undefined;
    const control = store.control();
    const providerId = target?.provider ?? control.rotationProvider ?? old.providerId;
    const sameProvider = providerId === old.providerId;
    const model = target?.model ?? control.rotationModel ?? (sameProvider ? options?.model : undefined);
    if (!providerId || !model) return reset("BB did not return a model for the new chat. The handoff is postponed.");

    const recent = outline.items.slice(-12).map((item) => ({
      role: item.role,
      excerpt: item.preview.slice(0, 420),
      link: `@thread:${r.thread}#msg=${item.messageSeq}`,
    }));
    const prompt = [
      "You are taking over the dispatcher role in the same workspace from the previous chat.",
      "Below are excerpts of the previous conversation for reference. Do not carry out old requests again.",
      JSON.stringify(recent),
      `Previous chat: @thread:${r.thread}`,
      ...(control.handoffNote.trim() ? [control.handoffNote.trim()] : []),
      `When you have read what you need to continue, reply with exactly this line: ${marker(r.ticket as string)}`,
      "If something fails, report the failure instead of the confirmation.",
    ].join("\n");
    setRoute(`phase = 'creating', source_seq = ?`, outline.items.at(-1)?.messageSeq ?? 0);
    const next = await threads.spawn({
      projectId: old.projectId,
      providerId,
      environment: { type: "reuse", environmentId: old.environmentId },
      model,
      ...(sameProvider && options?.reasoningLevel ? { reasoningLevel: options.reasoningLevel } : {}),
      ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {}),
      title: preparingTitle(r.ticket as string),
      prompt,
    });
    setRoute(`candidate = ?, phase = 'checking'`, next.id);
  }

  async function finish(r: Route, answer: string | null) {
    if (answer?.trim() !== marker(r.ticket as string)) {
      return reset("The new chat did not confirm it was ready. The dispatcher stays in the current chat.");
    }
    const next = r.candidate as string;
    if (store.thread() !== r.thread) return; // the dispatcher was changed meanwhile; the route is not ours anymore
    // Commit only after checking the destination and that nothing new happened in the source.
    const [old, dest, outline] = await Promise.all([
      threads.get({ threadId: r.thread }),
      threads.get({ threadId: next }),
      threads.conversationOutline({ threadId: r.thread }),
    ]);
    if (old.status !== "idle" || old.queuedMessageCount || (outline.items.at(-1)?.messageSeq ?? 0) !== r.sourceSeq) {
      return reset("The previous chat has a new conversation. Staying there.");
    }
    if (!old.environmentId || dest.environmentId !== old.environmentId || dest.archivedAt !== null) {
      return reset("The new chat's workspace could not be confirmed. The dispatcher stays in the current chat.");
    }
    if (store.thread() !== r.thread) return;
    setRoute(`phase = 'moving'`);
    await move(r);
  }

  const MOVE_PASSES = 50;

  async function move(r: Route) {
    const next = r.candidate as string;
    if (store.thread() !== r.thread) return;
    try {
      const old = await threads.get({ threadId: r.thread });
      await threads.update({ threadId: next, title: old.title?.trim() || FALLBACK_TITLE });
      if (old.pinnedAt != null) {
        const destination = await threads.get({ threadId: next });
        if (destination.pinnedAt == null) await threads.pin({ threadId: next });
      }
      // Moved children disappear from the next page. The recorded phase lets a restart retry from the
      // old parent's remaining children, using the same ids.
      // A pass that moves no new id ends the loop, and the pass count is capped: a list that keeps returning
      // moved children, or a huge family, must not spin. The cap retries on the next tick.
      const movedIds = new Set<string>();
      for (let pass = 0; ; pass += 1) {
        if (pass >= MOVE_PASSES) throw new Error("Too many child threads to move in one pass");
        const children = await threads.list({
          parentThreadId: r.thread,
          archived: false,
          includeHidden: true,
          limit: 100,
        });
        const fresh = children.filter((child) => !movedIds.has(child.id));
        if (!fresh.length) break;
        for (const child of fresh) {
          const moved = await threads.update({ threadId: child.id, parentThreadId: next });
          if (moved.parentThreadId !== next) throw new Error(`New parent was not confirmed for ${child.id}`);
          movedIds.add(child.id);
        }
      }
      if (old.pinnedAt != null) await threads.unpin({ threadId: old.id });
    } catch (error) {
      bb.log.warn(`Dispatcher handoff will retry: ${String(error)}`);
      return;
    }
    if (store.thread() !== r.thread) return;
    store.rotateTo(next);
    setRoute(`notice = 'none', phase = 'ready', candidate = NULL, ticket = NULL`);
    endTicket();
    await announce("The new dispatcher chat is ready.", next);
    await flush();
  }

  async function advance() {
    const r = route();
    if (!r) return;
    if (r.phase === "ready") return flush();
    if (r.phase === "moving") return move(r);
    if (!store.control().rotationEnabled) {
      return reset("Dispatcher rotation was turned off. The dispatcher stays in the current chat.");
    }
    // Every phase before `moving` is bounded by the same timeout, `requested` included (a busy source waits).
    if (Date.now() - r.started > HANDOFF_TIMEOUT_MINUTES * 60_000) {
      return reset("The new chat was not confirmed in time. The dispatcher stays in the current chat.");
    }
    if (r.phase === "requested") {
      try {
        await start(r);
      } catch (error) {
        bb.log.warn(`Dispatcher preparation: ${String(error)}`);
        // A rejected spawn may still have committed (a transport failure). Look the chat up by its ticket:
        // found -> carry on with it; not found -> nothing was created, so end the handoff now, not in 5 minutes.
        const ticket = r.ticket as string;
        const found = await findByTicket(ticket).catch(() => undefined);
        if (found) setRoute(`phase = 'checking', candidate = ?`, found);
        else if (found === null && route()?.ticket === ticket) {
          await reset("The handoff could not be prepared. The dispatcher stays in the current chat.");
        }
      }
      return;
    }
    let current: Route = r;
    if (r.phase === "creating") {
      const found = await findByTicket(r.ticket as string);
      if (found) {
        setRoute(`phase = 'checking', candidate = ?`, found);
        current = route() as Route;
      }
    }
    if (current.candidate) {
      const dest = await threads.get({ threadId: current.candidate });
      if (dest.status === "idle") return finish(current, (await threads.output({ threadId: dest.id })).output);
      if (dest.status === "error" || dest.archivedAt !== null) {
        return reset("Preparing the new chat was interrupted. The dispatcher stays in the current chat.");
      }
    }
  }

  async function decide(thread: string, action: "transfer" | "later", target?: { provider: string; model: string }) {
    const r = route();
    if (!r || !enabled()) return DISABLED_MESSAGE;
    if (thread !== r.thread) return "This offer belongs to a previous chat.";
    if (r.phase !== "ready") return "A transfer is already requested.";
    if (action === "later") {
      if (r.notice === "offered") setRoute(`notice = 'later'`);
      return "Staying in this chat.";
    }
    const ticket = randomUUID();
    if (target) {
      db.prepare(`INSERT INTO beesk_route_target (ticket, provider, model) VALUES (?, ?, ?)`).run(
        ticket,
        target.provider,
        target.model,
      );
    }
    setRoute(`phase = 'requested', ticket = ?, started = ?`, ticket, Date.now());
    kick();
    await advance();
    return route()?.phase === "ready" ? "The transfer did not happen." : "Transfer requested.";
  }

  return {
    route,
    enabled,
    /** Run a route-changing operation in the same queue as every handoff step. */
    serial,

    choose: (thread: string, action: "transfer" | "later", target?: { provider: string; model: string }) =>
      serial(() => decide(thread, action, target)),

    /** The RPC and popup choice: acts only on an open offer. */
    choice: (thread: string, action: "transfer" | "later") =>
      serial(async () => {
        const r = route();
        if (!r || !enabled()) return DISABLED_MESSAGE;
        return r.notice === "offered" ? decide(thread, action) : "The offer is already closed.";
      }),

    /** Abandon a transfer that has not started moving children. */
    cancel: () =>
      serial(async () => {
        const r = route();
        if (!r || !enabled()) return DISABLED_MESSAGE;
        if (r.phase === "ready") return "No transfer is in progress.";
        if (r.phase === "moving") return "Moving child threads has already started.";
        await reset("Transfer cancelled. Staying in this chat.");
        return "Transfer cancelled.";
      }),

    /** Called on every `thread.idle`: advance a handoff and, once per dispatcher, offer one at the threshold. */
    idle: (id: string, answer: string | null) =>
      serial(async () => {
        const current = route();
        if (!current || !enabled() || (id !== current.thread && id !== current.candidate)) return;
        if (current.candidate === id) return current.phase === "moving" ? move(current) : finish(current, answer);
        if (current.phase !== "ready") return advance();
        if (current.notice !== "none") return;
        const { usage } = await threads.context({ threadId: id });
        const limit = rotationThreshold(usage?.modelContextWindow ?? null, store.control().rotationThresholdTokens);
        if (!usage || usage.usedTokens < limit) return;
        setRoute(`notice = 'offered'`);
        await notifier
          .publish({
            kind: "offer",
            title: "Dispatcher context is large",
            body: `The dispatcher reached ${limit.toLocaleString("en-US")} tokens. Move the work to a fresh chat?`,
            threadId: id,
            offerFor: id,
          })
          .catch(() => undefined);
      }),

    failed: (id: string) =>
      serial(async () => {
        const r = route();
        if (r && r.candidate === id && r.phase !== "moving") {
          await reset("The new chat is not ready. The dispatcher stays in the current chat.");
        }
      }),

    tick: () => serial(advance),

    /** Hand a message to the dispatcher, or hold it while a handoff is in progress. For later voice or chat bridges. */
    deliver: (text: string) =>
      serial(async () => {
        const r = route();
        if (!r || !enabled()) return false;
        if (r.phase === "ready") await send(r.thread, text);
        else db.prepare(`INSERT INTO beesk_buffer (text) VALUES (?)`).run(text);
        return true;
      }),

    unsent: () => db.prepare(`SELECT id, text, sending FROM beesk_buffer ORDER BY id LIMIT 50`).all(),
    /** A handoff is in flight. Counts even after rotation was turned off, until it has been wound down. */
    busy: () => {
      const r = route();
      return r !== null && r.phase !== "ready";
    },
    /** Buffered messages not yet tried. Rows already marked as sending wait for the user in `unsent`. */
    buffered: () => (db.prepare(`SELECT COUNT(*) AS n FROM beesk_buffer WHERE sending = 0`).get() as { n: number }).n,
  };
}

export type Rotation = ReturnType<typeof createRotation>;
