import { afterEach, describe, expect, it, vi } from "vitest";
import { makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { sidebarMigrations } from "../sidebar/server";
import { createFakePluginHost } from "../sidebar/test-server";
import { dispatcherFixture, NEXT, SOURCE, type DispatcherFixture } from "./test-dispatcher";
import { DISPATCHER_MIGRATIONS } from "./store";

const open: DispatcherFixture[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(open.splice(0).map((fixture) => fixture.dispose()));
});
async function fixture(...args: Parameters<typeof dispatcherFixture>) {
  const f = await dispatcherFixture(...args);
  open.push(f);
  return f;
}
const worker = (id: string) =>
  makeThreadResponse({ id, title: "Task", status: "idle", visibility: "visible" } as never);
const child = (id: string, parentThreadId = SOURCE) =>
  makeThreadResponse({ id, parentThreadId, archivedAt: null, status: "idle" } as never);
const count = (f: DispatcherFixture, table: string) =>
  (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const phase = (f: DispatcherFixture) => f.dispatcher.rotation.route()?.phase;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

describe("changing the dispatcher during a handoff", () => {
  it("waits for the handoff step in the rotation queue, then leaves a clean route and no rotation to the candidate", async () => {
    const f = await fixture({ used: 500_000 });
    await f.idle(f.source);
    const held = gate();
    f.state.spawnGate = held.promise;

    const transfer = f.rpc("dispatcherChoice", { thread: SOURCE, action: "transfer" });
    await flush();
    const change = f.rpc("setDispatcher", { threadId: "thr_other" });
    await flush();
    expect(f.dispatcher.store.thread()).toBe(SOURCE); // queued behind the spawn, not interleaved

    held.release();
    await Promise.all([transfer, change]);
    expect(f.dispatcher.store.thread()).toBe("thr_other");
    expect(f.dispatcher.rotation.route()).toMatchObject({ phase: "ready", ticket: null, candidate: null });

    f.ready();
    await f.idle(f.candidate, f.state.answer);
    expect(f.dispatcher.store.thread()).toBe("thr_other"); // the old handoff never took over
  });

  it("does not rotate when the dispatcher changed under a move that was already running", async () => {
    const f = await fixture({ used: 500_000 });
    f.children.push(child("c1"));
    await f.idle(f.source);
    await f.cli("transfer");
    f.ready();
    // An outside change lands while the first child is being re-parented.
    f.state.onChildUpdate = () => void f.dispatcher.store.setDispatcher("thr_other");
    await f.idle(f.candidate, f.state.answer);
    await flush();
    expect(f.dispatcher.store.thread()).toBe("thr_other");
    expect(f.dispatcher.store.inLineage(NEXT)).toBe(false);
  });
});

describe("stale queues are cleared", () => {
  it("drops buffered messages and reminders when the dispatcher changes or is cleared", async () => {
    const f = await fixture();
    const queue = () => {
      f.db.prepare(`INSERT INTO beesk_buffer (text) VALUES ('held')`).run();
      f.db
        .prepare(`INSERT INTO beesk_reminder (id, thread_id, kind, created, due) VALUES ('r', 't', 'finished', 1, 2)`)
        .run();
    };
    queue();
    await f.cli("set", "thr_other");
    expect([count(f, "beesk_buffer"), count(f, "beesk_reminder")]).toEqual([0, 0]);
    queue();
    await f.cli("clear");
    expect([count(f, "beesk_buffer"), count(f, "beesk_reminder")]).toEqual([0, 0]);
  });

  it("drops the buffer and reminders when the dispatcher thread is deleted", async () => {
    const f = await fixture();
    f.db.prepare(`INSERT INTO beesk_buffer (text) VALUES ('held')`).run();
    await f.emit("thread.deleted", { thread: f.source });
    expect(count(f, "beesk_buffer")).toBe(0);
    expect(f.dispatcher.store.thread()).toBeNull();
  });

  it("removes the provider/model override when the ticket finishes, by success or by failure", async () => {
    const f = await fixture({ used: 500_000 });
    await f.cli("transfer", "prov-b", "model-b");
    expect(count(f, "beesk_route_target")).toBe(1);
    f.ready();
    await f.idle(f.candidate, f.state.answer);
    expect(f.dispatcher.store.thread()).toBe(NEXT);
    expect(count(f, "beesk_route_target")).toBe(0);

    const g = await fixture();
    await g.cli("transfer", "prov-b", "model-b");
    await g.cli("cancel");
    expect(count(g, "beesk_route_target")).toBe(0);
  });
});

describe("moving child threads", () => {
  it("ends when a pass moves no new child, even if the list still shows moved ones", async () => {
    const f = await fixture({ used: 500_000 });
    f.children.push(child("c1"), child("c2"), child("c3"));
    f.state.sticky = true;
    await f.cli("transfer");
    f.ready();
    await f.idle(f.candidate, f.state.answer);
    expect(f.dispatcher.store.thread()).toBe(NEXT);
    expect(f.state.updates).toBe(3);
  });

  it("caps the passes of an endless list and keeps the handoff to retry later", async () => {
    const f = await fixture({ used: 500_000 });
    f.state.endless = true;
    await f.cli("transfer");
    f.ready();
    await f.idle(f.candidate, f.state.answer);
    expect(f.state.updates).toBe(50);
    expect(f.dispatcher.store.thread()).toBe(SOURCE);
    expect(phase(f)).toBe("moving");
  });
});

describe("handoff timeout and spawn failures", () => {
  it("resets a request that waits too long for a busy dispatcher", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    f.source.status = "active";
    await f.cli("transfer");
    expect(phase(f)).toBe("requested");
    await f.dispatcher.rotation.tick();
    expect(phase(f)).toBe("requested");
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.dispatcher.rotation.tick();
    expect(phase(f)).toBe("ready");
  });

  it("ends the handoff at once when the spawn is rejected and no chat exists", async () => {
    const f = await fixture();
    f.state.spawnError = "lost";
    const result = await f.cli("transfer", "prov-b", "model-b");
    expect(result.stdout).toContain("did not happen");
    expect(phase(f)).toBe("ready");
    expect(count(f, "beesk_route_target")).toBe(0);
  });

  it("flushes messages held for the handoff once a rejected spawn ends it", async () => {
    const f = await fixture();
    f.state.spawnError = "lost";
    const held = gate();
    f.state.spawnGate = held.promise;
    const transfer = f.cli("transfer", "prov-b", "model-b");
    await flush();
    const delivered = f.dispatcher.rotation.deliver("while moving");
    held.release();
    await Promise.all([transfer, delivered]);
    expect(f.messages).toContainEqual([SOURCE, "while moving"]);
    expect(count(f, "beesk_buffer")).toBe(0);
  });

  it("keeps going with a chat created before the spawn call failed, found by ticket past the first page", async () => {
    const f = await fixture();
    f.state.spawnError = "committed";
    f.state.filler = 150;
    await f.cli("transfer");
    expect(phase(f)).toBe("checking");
    expect(f.dispatcher.rotation.route()?.candidate).toBe(NEXT);
  });

  it("recovers a candidate after a restart in the creating phase, beyond the first 100 chats", async () => {
    const f = await fixture();
    f.state.filler = 130;
    await f.cli("transfer");
    f.db.prepare(`UPDATE beesk_route SET phase = 'creating', candidate = NULL WHERE id = 1`).run();
    const g = await f.reload();
    await g.dispatcher.rotation.tick();
    expect(g.dispatcher.rotation.route()).toMatchObject({ phase: "checking", candidate: NEXT });
  });

  it("winds a handoff down when rotation is turned off meanwhile", async () => {
    const f = await fixture();
    f.source.status = "active";
    await f.cli("transfer");
    expect(phase(f)).toBe("requested");
    await f.rpc("updateDispatcherControl", { rotationEnabled: false });
    expect(phase(f)).toBe("ready");
  });
});

describe("agent instructions scope", () => {
  const ask = (f: DispatcherFixture, id: string, parentThreadId: string | null) =>
    f.harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ thread: { id, parentThreadId } }),
    );

  it("gives the child text only to direct children of the dispatcher or of an earlier dispatcher chat", async () => {
    const f = await fixture({ used: 500_000 });
    expect((await ask(f, "kid", SOURCE)).instructions).toContain("Keep your context compact");
    expect((await ask(f, "stranger-kid", "some-other-parent")).instructions).toBeNull();

    await f.cli("transfer");
    f.ready();
    await f.idle(f.candidate, f.state.answer);
    expect(f.dispatcher.store.thread()).toBe(NEXT);
    expect((await ask(f, "kid", NEXT)).instructions).toContain("Keep your context compact");
    expect((await ask(f, "kid-of-old", SOURCE)).instructions).toContain("Keep your context compact");
    expect((await ask(f, "stranger-kid", "some-other-parent")).instructions).toBeNull();
  });
});

describe("reminders and timers", () => {
  it("does not remind about the dispatcher, a candidate or an earlier dispatcher chat finishing", async () => {
    const f = await fixture();
    await f.idle(f.source, "I handled it");
    expect(f.dispatcher.reminders.pending()).toEqual([]);
    await f.idle(worker("w"), "result");
    expect(f.dispatcher.reminders.pending().map((item) => item.thread_id)).toEqual(["w"]);
  });

  it("keeps a reminder without an escalation channel until it is acknowledged", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    await f.emit("interaction.pending", { thread: worker("t") });
    f.state.listRows = [{ id: "t", archivedAt: null, hasPendingInteraction: true, status: "idle" }];
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.dispatcher.reminders.sweep();
    const [item] = f.dispatcher.reminders.pending();
    expect(item?.thread_id).toBe("t");
    const listed = JSON.parse((await f.cli("pending")).stdout as string) as Array<{ id: string }>;
    expect(listed.map((entry) => entry.id)).toEqual([item!.id]);
    await f.cli("ack", item!.id);
    expect(f.dispatcher.reminders.pending()).toEqual([]);
  });

  it("stops the timer when reminders are turned off while rows wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    const f = await fixture();
    await f.emit("interaction.pending", { thread: worker("t") });
    expect(f.dispatcher.ticker.armed()).toBe(true);
    await f.rpc("updateDispatcherControl", { remindersEnabled: false });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(f.dispatcher.ticker.armed()).toBe(false);
  });
});

describe("task group pruning", () => {
  it("re-checks a missing thread before deleting its group", async () => {
    const f = await fixture();
    f.children.push(child("alive"), child("gone"));
    await f.cli("task-group", "alive", "personal");
    await f.cli("task-group", "gone", "personal");
    // The list omits both; only the one that is really archived may lose its group.
    f.state.hidden.add("alive");
    f.state.hidden.add("gone");
    f.children.find((row) => row.id === "gone")!.archivedAt = 5;
    await f.dispatcher.pruneGroups();
    const groups = (await f.rpc("getDispatcherGroups", {})) as { categories: Record<string, string> };
    expect(Object.keys(groups.categories)).toEqual(["alive"]);
  });
});

describe("thread-forgotten hook", () => {
  it("runs every callback in isolation, with or without a dispatcher", async () => {
    const f = await fixture({ chosen: false });
    const seen: string[] = [];
    f.dispatcher.onThreadForgotten(() => {
      throw new Error("boom");
    });
    f.dispatcher.onThreadForgotten((id) => void seen.push(id));
    await f.emit("thread.deleted", { thread: worker("gone") });
    expect(seen).toEqual(["gone"]);
  });
});

describe("migrations", () => {
  it("is a no-op the second time and keeps the data", () => {
    const { bb } = createFakePluginHost({ pluginId: "beesk" });
    const db = bb.storage.database();
    const statements = [...sidebarMigrations, ...DISPATCHER_MIGRATIONS];
    bb.storage.migrate(db, statements);
    const applied = db.prepare(`SELECT COUNT(*) AS n FROM _bb_migrations`).get() as { n: number };
    db.prepare(`INSERT INTO beesk_task_group (thread_id, category) VALUES ('t', 'work')`).run();
    db.prepare(`UPDATE beesk_dispatcher SET thread_id = 'd' WHERE id = 1`).run();
    expect(() => bb.storage.migrate(db, statements)).not.toThrow();
    expect(db.prepare(`SELECT COUNT(*) AS n FROM _bb_migrations`).get()).toEqual(applied);
    expect(applied.n).toBe(statements.length);
    expect(db.prepare(`SELECT thread_id FROM beesk_task_group`).all()).toEqual([{ thread_id: "t" }]);
    expect(db.prepare(`SELECT thread_id FROM beesk_dispatcher WHERE id = 1`).get()).toEqual({ thread_id: "d" });
  });
});
