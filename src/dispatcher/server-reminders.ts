import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Notifier } from "../notify/server-notify";
import { REMINDER_CLAIM_MINUTES, REMINDER_RETRY_MINUTES } from "./control";
import type { DispatcherStore } from "./store";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;
const MINUTE = 60_000;
const PENDING_LIMIT = 30;

type ReminderKind = "blocked" | "finished" | "error";
interface ReminderRow {
  id: string;
  thread_id: string;
  kind: ReminderKind;
  created: number;
  due: number;
}
type ThreadLike = { id: string; title: string | null; visibility: string; archivedAt: number | null };

const KIND_LABEL: Record<ReminderKind, string> = {
  blocked: "needs your answer",
  finished: "has a result ready",
  error: "needs an error check",
};
const KIND_PLURAL: Record<ReminderKind, string> = {
  blocked: "need your answer",
  finished: "have a result ready",
  error: "need an error check",
};

/**
 * The reminder queue: one row per thread that needs the user (blocked, finished with a reply, failed), due
 * after a delay. Blocked and failed threads also raise a notice at once; finished ones are only queued.
 * A due row is checked against the thread's current state, so an answered thread is dropped silently.
 */
export function createReminders(deps: {
  bb: BbPluginApi;
  db: Db;
  store: DispatcherStore;
  notifier: Notifier;
  kick: () => void;
}) {
  const { bb, db, store, notifier, kick } = deps;

  const active = () => store.thread() !== null && store.control().remindersEnabled;
  const delay = () => store.control().reminderDelayMinutes * MINUTE;

  const remember = (thread: ThreadLike, kind: ReminderKind) => {
    if (!active() || thread.archivedAt !== null || thread.visibility === "hidden") return false;
    const at = Date.now();
    db.prepare(
      `INSERT INTO beesk_reminder (id, thread_id, kind, created, due) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET id = excluded.id, kind = excluded.kind, created = excluded.created, due = excluded.due`,
    ).run(randomUUID(), thread.id, kind, at, at + delay());
    kick();
    return true;
  };

  const drop = (threadId: string) => db.prepare(`DELETE FROM beesk_reminder WHERE thread_id = ?`).run(threadId);
  const dropById = (id: string) => db.prepare(`DELETE FROM beesk_reminder WHERE id = ?`).run(id).changes;
  const exists = (id: string) => db.prepare(`SELECT 1 FROM beesk_reminder WHERE id = ?`).get(id) !== undefined;
  const count = () => (db.prepare(`SELECT COUNT(*) AS n FROM beesk_reminder`).get() as { n: number }).n;

  /** Does the thread still need the user for this kind of event? Replaces any third-party inbox query. */
  async function stillNeeds(threadId: string, kind: ReminderKind): Promise<boolean> {
    const [row] = await bb.sdk.threads.list({ threadIds: [threadId], includeHidden: true, limit: 1 });
    if (!row || row.archivedAt !== null) return false;
    if (kind === "blocked") return row.hasPendingInteraction;
    if (kind === "error") return row.status === "error";
    return row.status === "idle" && (row.lastReadAt === null || row.lastReadAt < row.latestAttentionAt);
  }

  let sweeping = false;

  return {
    remember,
    drop,
    count,
    active,
    ack: (id: string) => dropById(id) > 0,

    /** Raise a notice for a thread that needs the user now, and queue its reminder. */
    async alert(thread: ThreadLike, kind: "blocked" | "error") {
      if (!remember(thread, kind)) return;
      await notifier
        .publish({
          kind,
          title: thread.title?.trim() || "Thread",
          body: `This thread ${KIND_LABEL[kind]}.`,
          threadId: thread.id,
        })
        .catch(() => undefined);
    },

    /** Newest first, bounded. */
    pending: (): ReminderRow[] =>
      db
        .prepare(`SELECT id, thread_id, kind, created, due FROM beesk_reminder ORDER BY created DESC LIMIT ?`)
        .all(PENDING_LIMIT) as ReminderRow[],

    /** One pass: reminders that are due and still relevant become one aggregated notice. */
    async sweep() {
      if (sweeping || !active()) return;
      sweeping = true;
      try {
        const due = db
          .prepare(`SELECT id, thread_id, kind, created, due FROM beesk_reminder WHERE due <= ? ORDER BY due LIMIT 40`)
          .all(Date.now()) as ReminderRow[];
        if (!due.length) return;
        const relevant: ReminderRow[] = [];
        for (const item of due) {
          let needed = false;
          try {
            needed = await stillNeeds(item.thread_id, item.kind);
          } catch {
            needed = true; // a failed lookup is not an answer: keep the row for the next pass
          }
          if (needed) relevant.push(item);
          else dropById(item.id);
        }
        // Acknowledgement is event-specific: a thread that raised a new event meanwhile has a new row id.
        const fresh = relevant.filter((item) => exists(item.id));
        if (!fresh.length) return;
        const parts = (Object.keys(KIND_PLURAL) as ReminderKind[])
          .map((kind) => {
            const n = fresh.filter((item) => item.kind === kind).length;
            if (!n) return "";
            return n === 1 ? `1 thread ${KIND_LABEL[kind]}` : `${n} threads ${KIND_PLURAL[kind]}`;
          })
          .filter(Boolean);
        // Claim before sending so a crash cannot repeat the notice.
        const claimed = Date.now() + REMINDER_CLAIM_MINUTES * MINUTE;
        for (const item of fresh) db.prepare(`UPDATE beesk_reminder SET due = ? WHERE id = ?`).run(claimed, item.id);
        const only = fresh.length === 1 ? fresh[0] : undefined;
        const outcome = await notifier.remind({
          kind: "reminder",
          title: "Still waiting for you",
          body: `${parts.join(", ")}.`,
          ...(only ? { threadId: only.thread_id } : {}),
        });
        for (const item of fresh) {
          if (outcome.retry) {
            db.prepare(`UPDATE beesk_reminder SET due = ? WHERE id = ?`).run(
              Date.now() + REMINDER_RETRY_MINUTES * MINUTE,
              item.id,
            );
          } else if (outcome.escalated) {
            dropById(item.id);
          }
          // Otherwise only the in-app popup was shown, which does not persist: the row stays (claimed for
          // 24 h) so `pending` still lists it until it is acknowledged or the thread's state changes.
        }
      } finally {
        sweeping = false;
      }
    },
  };
}

export type Reminders = ReturnType<typeof createReminders>;
