import { afterEach, describe, expect, it, vi } from "vitest";
import { makePluginAgentConfigurationContext, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { dispatcherFixture, SOURCE, type DispatcherFixture } from "./test-dispatcher";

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
const worker = (id = "worker", overrides: Record<string, unknown> = {}) =>
  makeThreadResponse({ id, title: "Worker task", status: "idle", visibility: "visible", ...overrides } as never);
const row = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  archivedAt: null,
  hasPendingInteraction: false,
  status: "idle",
  lastReadAt: null,
  latestAttentionAt: 5,
  ...overrides,
});
const pending = (f: DispatcherFixture) => f.dispatcher.reminders.pending();
const reminders = (f: DispatcherFixture) => f.notices().filter((notice) => notice.kind === "reminder");

describe("off means off", () => {
  it("with no dispatcher: RPCs say disabled, events do nothing, no timer, no outbound call, no instructions", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
    const f = await fixture({ chosen: false, control: { desktopNotifications: true } });
    for (const input of [{}, null, undefined]) {
      await expect(f.rpc("getDispatcherGroups", input)).resolves.toMatchObject({ thread: null, categories: {} });
      await expect(f.rpc("dispatcherRoute", input)).resolves.toEqual({ enabled: false, thread: null, offered: false });
      await expect(f.rpc("dispatcherOverview", input)).resolves.toMatchObject({ enabled: false, pending: 0 });
      await expect(f.rpc("getDispatcherControl", input)).resolves.toMatchObject({ enabled: false });
    }
    await expect(f.rpc("dispatcherChoice", { thread: SOURCE, action: "transfer" })).resolves.toMatchObject({
      enabled: false,
      message: expect.stringContaining("off"),
    });
    expect(await f.cli("transfer")).toMatchObject({ exitCode: 1 });

    const thread = worker();
    f.state.used = 900_000;
    await f.emit("interaction.pending", { thread });
    await f.emit("thread.failed", { thread, error: "boom" });
    await f.idle(thread, "result text");
    await f.idle(f.source, "dispatcher text");
    await f.emit("thread.archived", { thread });

    expect(vi.getTimerCount()).toBe(0);
    expect(f.notices()).toEqual([]);
    expect(f.pushCalls).toEqual([]);
    expect(f.harness.inspection.sdk.calls.filter((call) => call.path === "threads.context")).toEqual([]);
    expect(pending(f)).toEqual([]);
    const config = await f.harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ thread: { id: SOURCE } }),
    );
    expect(config.instructions).toBeNull();
  });

  it("with a dispatcher but nothing pending there is still no timer; one arms only while work is pending", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"] });
    const f = await fixture();
    expect(vi.getTimerCount()).toBe(0);
    await f.idle(f.source);
    expect(vi.getTimerCount()).toBe(0);
    await f.idle(worker(), "done");
    expect(vi.getTimerCount()).toBe(1);
    await f.emit("thread.active", { thread: worker() });
    expect(f.dispatcher.ticker.armed()).toBe(true);
    await f.dispose();
    expect(f.dispatcher.ticker.armed()).toBe(false);
  });

  it("clearing the dispatcher turns everything off again", async () => {
    const f = await fixture();
    await f.idle(worker(), "done");
    expect(pending(f)).toHaveLength(1);
    await f.cli("clear");
    expect(await f.rpc("dispatcherRoute", {})).toMatchObject({ enabled: false });
    const before = pending(f).length;
    await f.idle(worker("other"), "done");
    expect(pending(f)).toHaveLength(before);
  });

  it("starts with auto-compact, desktop notifications and nothing else on", async () => {
    const f = await fixture({ chosen: false });
    expect(await f.rpc("getDispatcherControl", {})).toMatchObject({
      settings: {
        autoCompactChildren: false,
        desktopNotifications: false,
        rotationProvider: null,
        rotationModel: null,
      },
    });
  });
});

describe("reminders", () => {
  it("queues one row per thread, due after the delay; active, archived and deleted threads drop it", async () => {
    const f = await fixture();
    const thread = worker();
    await f.idle(thread, "result");
    const [first] = pending(f);
    expect(first).toMatchObject({ thread_id: "worker", kind: "finished" });
    expect(first!.due - first!.created).toBe(5 * 60_000);
    await f.idle(thread, "another result");
    expect(pending(f)).toHaveLength(1);
    expect(pending(f)[0]!.id).not.toBe(first!.id);

    await f.emit("thread.active", { thread });
    expect(pending(f)).toEqual([]);
    await f.emit("interaction.pending", { thread });
    expect(pending(f)).toHaveLength(1);
    await f.emit("thread.archived", { thread });
    expect(pending(f)).toEqual([]);
    await f.emit("thread.failed", { thread, error: "x" });
    await f.emit("thread.deleted", { thread });
    expect(pending(f)).toEqual([]);

    await f.idle(thread, null);
    await f.idle(worker("hidden", { visibility: "hidden" }), "result");
    await f.idle(worker("gone", { archivedAt: 5 }), "result");
    expect(pending(f)).toEqual([]);
  });

  it("pops up a blocked or failed thread at once, but only queues a finished one", async () => {
    const f = await fixture();
    await f.idle(worker("a"), "done");
    expect(f.notices()).toEqual([]);
    await f.emit("interaction.pending", { thread: worker("b") });
    await f.emit("thread.failed", { thread: worker("c"), error: "x" });
    expect(f.notices().map((notice) => [notice.kind, notice.threadId])).toEqual([
      ["blocked", "b"],
      ["error", "c"],
    ]);
  });

  it("sends one aggregated popup for due threads that still need the user and drops the answered ones", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    await f.emit("interaction.pending", { thread: worker("blocked") });
    await f.idle(worker("finished"), "result");
    await f.emit("thread.failed", { thread: worker("failed"), error: "x" });
    await f.idle(worker("answered"), "result");
    f.state.listRows = [
      row("blocked", { hasPendingInteraction: true, status: "idle" }),
      row("finished"),
      row("failed", { status: "error" }),
      row("answered", { lastReadAt: 9 }),
    ];
    const popups = f.notices().length;
    await f.dispatcher.reminders.sweep();
    expect(reminders(f)).toEqual([]); // not due yet

    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.dispatcher.reminders.sweep();
    await f.dispatcher.reminders.sweep();
    expect(reminders(f)).toHaveLength(1);
    expect(f.notices()).toHaveLength(popups + 1);
    expect(reminders(f)[0]!.body).toBe(
      "1 thread needs your answer, 1 thread has a result ready, 1 thread needs an error check.",
    );
    // No escalation channel: the popup does not persist, so the rows stay for `pending`/`ack` (claimed 24 h).
    expect(
      pending(f)
        .map((item) => item.thread_id)
        .sort(),
    ).toEqual(["blocked", "failed", "finished"]);
    expect(pending(f)[0]!.due - Date.now()).toBe(24 * 60 * 60_000);
  });

  it("keeps a reminder for a retry when an escalation channel did not deliver, and drops it when it did", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = await fixture();
    let delivered = false;
    f.dispatcher.notifier.registerChannel({ id: "later-channel", send: async () => delivered });
    await f.emit("interaction.pending", { thread: worker("t") });
    f.state.listRows = [row("t", { hasPendingInteraction: true })];
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await f.dispatcher.reminders.sweep();
    expect(pending(f)).toHaveLength(1);
    expect(pending(f)[0]!.due - Date.now()).toBe(15 * 60_000);
    delivered = true;
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await f.dispatcher.reminders.sweep();
    expect(pending(f)).toEqual([]);
  });

  it("acknowledges one event by id and lists at most 30", async () => {
    const f = await fixture();
    await f.idle(worker("a"), "done");
    await f.idle(worker("b"), "done");
    const ids = pending(f).map((item) => item.id);
    expect(await f.cli("ack", ids[0]!)).toMatchObject({ exitCode: 0, stdout: "Acknowledged.\n" });
    expect(await f.cli("ack", ids[0]!)).toMatchObject({ stdout: "The event is already closed.\n" });
    expect(pending(f)).toHaveLength(1);

    for (let i = 0; i < 40; i++) {
      f.db
        .prepare(`INSERT INTO beesk_reminder (id, thread_id, kind, created, due) VALUES (?, ?, 'finished', ?, ?)`)
        .run(`e${i}`, `t${i}`, 100 + i, 200 + i);
    }
    const listed = JSON.parse((await f.cli("pending")).stdout as string) as unknown[];
    expect(listed).toHaveLength(30);
  });

  it("does nothing when reminders are turned off", async () => {
    const f = await fixture({ control: { remindersEnabled: false } });
    await f.idle(worker(), "done");
    await f.emit("interaction.pending", { thread: worker() });
    expect(pending(f)).toEqual([]);
    expect(f.notices()).toEqual([]);
  });
});

describe("notifications", () => {
  it("shows the in-app popup always and calls the push-notifications plugin only when enabled", async () => {
    const f = await fixture();
    await f.emit("interaction.pending", { thread: worker("a") });
    expect(f.notices()).toHaveLength(1);
    expect(f.pushCalls).toEqual([]);

    await f.rpc("updateDispatcherControl", { desktopNotifications: true });
    await f.emit("interaction.pending", { thread: worker("b") });
    expect(f.pushCalls).toHaveLength(1);
    expect(f.pushCalls[0]).toMatchObject({
      pluginId: "push-notifications",
      method: "notifications.send",
      input: { threadId: "b" },
    });
  });

  it("a missing or failing push-notifications plugin never throws", async () => {
    const f = await fixture({
      control: { desktopNotifications: true },
      pushRpc: async () => {
        throw new Error("plugin_not_found");
      },
    });
    await expect(f.emit("interaction.pending", { thread: worker() })).resolves.toBeDefined();
    expect(f.notices()).toHaveLength(1);
  });
});

describe("task groups", () => {
  it("prunes groups of threads that are no longer active children of the dispatcher", async () => {
    const f = await fixture();
    for (const id of ["keep", "archived", "moved", "gone"]) {
      f.children.push({ ...f.source, id, parentThreadId: SOURCE, archivedAt: null } as never);
      await f.cli("task-group", id, "personal");
    }
    f.children[1]!.archivedAt = 7;
    f.children[2]!.parentThreadId = "somewhere-else";
    f.children.splice(3, 1);
    await f.dispatcher.pruneGroups();
    expect(await f.rpc("getDispatcherGroups", {})).toMatchObject({ categories: { keep: "personal" } });
    expect(Object.keys(((await f.rpc("getDispatcherGroups", {})) as { categories: object }).categories)).toEqual([
      "keep",
    ]);
  });

  it("prunes on archive and re-parent events, and when the dispatcher changes", async () => {
    const f = await fixture();
    for (const id of ["a", "b", "c"]) {
      f.children.push({ ...f.source, id, parentThreadId: SOURCE, archivedAt: null } as never);
      await f.cli("task-group", id, "work");
    }
    await f.emit("thread.archived", { thread: f.children[0] });
    await f.emit("experimental_thread.parentChanged", {
      thread: { ...f.children[1], parentThreadId: "x" },
      previousParentThreadId: SOURCE,
    });
    expect(Object.keys(((await f.rpc("getDispatcherGroups", {})) as { categories: object }).categories)).toEqual(["c"]);

    await f.rpc("setDispatcher", { threadId: "thr_other" });
    expect(((await f.rpc("getDispatcherGroups", {})) as { categories: object }).categories).toEqual({});
  });

  it("task-group exits 1 for a thread that is not an active child, or an unknown group", async () => {
    const f = await fixture();
    f.children.push(
      { ...f.source, id: "stranger", parentThreadId: "somewhere-else", archivedAt: null } as never,
      { ...f.source, id: "archived", parentThreadId: SOURCE, archivedAt: 7 } as never,
    );
    expect(await f.cli("task-group", "stranger", "work")).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("not an active child"),
    });
    expect(await f.cli("task-group", "archived", "work")).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("not an active child"),
    });
    expect(await f.cli("task-group", "stranger", "nowhere")).toMatchObject({ exitCode: 1 });
    expect(((await f.rpc("getDispatcherGroups", {})) as { categories: object }).categories).toEqual({});
  });

  it("does not delete anything when the child list cannot be read", async () => {
    const f = await fixture();
    f.children.push({ ...f.source, id: "a", parentThreadId: SOURCE, archivedAt: null } as never);
    await f.cli("task-group", "a", "work");
    f.harness.inspection.sdk.stub("threads.list", async () => {
      throw new Error("offline");
    });
    await f.dispatcher.pruneGroups();
    expect(((await f.rpc("getDispatcherGroups", {})) as { categories: object }).categories).toEqual({ a: "work" });
  });
});

describe("auto-compact", () => {
  const setup = async (on: boolean) => {
    const f = await fixture({ control: { autoCompactChildren: on } });
    f.state.ancestors = [SOURCE];
    f.state.used = 240_000;
    return f;
  };

  it("never compacts while off (the default)", async () => {
    const f = await setup(false);
    await f.idle(worker(), "done");
    expect(f.compactions).toEqual([]);
  });

  it("compacts a lineage descendant once, without a loop or a reminder from its own idle", async () => {
    const f = await setup(true);
    await f.idle(worker("w", { providerId: "any-provider" }), "done");
    expect(f.compactions).toEqual(["w"]);
    const id = pending(f)[0]!.id;
    await f.emit("thread.active", { thread: worker("w") });
    await f.idle(worker("w"), null);
    expect(f.compactions).toEqual(["w"]);
    expect(pending(f)[0]!.id).toBe(id);
    await f.idle(worker("w"), "later");
    expect(f.compactions).toEqual(["w"]); // cooldown
  });

  it("never compacts threads outside the lineage or below the threshold, nor the dispatcher", async () => {
    const f = await setup(true);
    f.state.ancestors = ["unrelated"];
    await f.idle(worker("outside"), "done");
    f.state.ancestors = [SOURCE];
    f.state.used = 1000;
    await f.idle(worker("small"), "done");
    f.state.used = 900_000;
    await f.idle(f.source, "done");
    expect(f.compactions).toEqual([]);
  });
});

describe("agent instructions", () => {
  const ask = (f: DispatcherFixture, id: string, parentThreadId: string | null = null) =>
    f.harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ thread: { id, parentThreadId } }),
    );

  it("gives the dispatcher and a rotation candidate the dispatcher text, children the compact-context text, others nothing", async () => {
    const f = await fixture();
    const dispatcher = await ask(f, SOURCE);
    expect(dispatcher.instructions).toContain("task-group");
    expect(dispatcher.instructions).toContain("`task`");
    expect(dispatcher.instructions).not.toMatch(/\.md|thr_/);
    expect((await ask(f, "child", SOURCE)).instructions).toContain("Keep your context compact");
    expect((await ask(f, "loner")).instructions).toBeNull();

    await f.cli("transfer");
    expect((await ask(f, "thr_next")).instructions).toBe(dispatcher.instructions);
  });

  it("uses the user's edited text and falls back to the default when cleared", async () => {
    const f = await fixture({
      control: { dispatcherInstructions: "Custom dispatcher text", childInstructions: "Custom child text" },
    });
    expect((await ask(f, SOURCE)).instructions).toBe("Custom dispatcher text");
    expect((await ask(f, "c", SOURCE)).instructions).toBe("Custom child text");
    await f.rpc("updateDispatcherControl", { dispatcherInstructions: null });
    expect((await ask(f, SOURCE)).instructions).toContain("dispatcher");
  });
});

describe("commands", () => {
  it("status reports thresholds as JSON", async () => {
    const f = await fixture();
    f.state.used = 1234;
    const status = JSON.parse((await f.cli("status")).stdout as string);
    expect(status).toEqual({
      enabled: true,
      dispatcher: SOURCE,
      phase: "ready",
      notice: "none",
      usedTokens: 1234,
      window: 1_000_000,
      dispatcherTokens: 400_000,
      limit: 400_000,
      workerTokens: 200_000,
      fallbackMinutes: 5,
      pending: 0,
    });
  });

  it("show is bounded to 200 lines, and with a thread and a relative path it opens the file", async () => {
    const f = await fixture();
    for (let i = 0; i < 250; i++) {
      f.db.prepare(`INSERT INTO beesk_task_group (thread_id, category) VALUES (?, 'work')`).run(`child-${i}`);
    }
    const out = ((await f.cli("show")).stdout as string).trimEnd().split("\n");
    expect(out).toHaveLength(200);
    expect(out.at(-1)).toBe("... 53 more");

    expect(await f.cli("show", SOURCE, "notes/a.md")).toMatchObject({ exitCode: 0 });
    expect(f.opened).toHaveLength(1);
    for (const bad of ["/etc/passwd", "../x", "a/../b", "a\\b"]) {
      expect(await f.cli("show", SOURCE, bad)).toMatchObject({ exitCode: 1 });
    }
    expect(f.opened).toHaveLength(1);
  });

  it("unsent lists held messages, at most 50", async () => {
    const f = await fixture();
    await f.cli("transfer");
    for (let i = 0; i < 60; i++) await f.dispatcher.rotation.deliver(`m${i}`);
    const unsent = JSON.parse((await f.cli("unsent")).stdout as string) as unknown[];
    expect(unsent).toHaveLength(50);
  });
});

describe("migrations", () => {
  it("creates the desk-control tables under Beesk names and leaves no old name behind", async () => {
    const f = await fixture();
    const names = (
      f.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>
    ).map((table) => table.name);
    for (const table of [
      "beesk_route",
      "beesk_route_target",
      "beesk_lineage",
      "beesk_task_group",
      "beesk_buffer",
      "beesk_reminder",
      "beesk_compaction",
    ]) {
      expect(names).toContain(table);
    }
    for (const old of [
      "desk_route",
      "desk_target",
      "desk_lineage",
      "desk_task_group",
      "desk_buffer",
      "reminders",
      "compactions",
    ]) {
      expect(names).not.toContain(old);
    }
  });
});
