import { afterEach, describe, expect, it } from "vitest";
import { dispatcherFixture, NEXT, SOURCE, type DispatcherFixture } from "./test-dispatcher";

const open: DispatcherFixture[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((fixture) => fixture.dispose()));
});
async function fixture(...args: Parameters<typeof dispatcherFixture>) {
  const f = await dispatcherFixture(...args);
  open.push(f);
  return f;
}
const route = (f: DispatcherFixture) => f.rpc("dispatcherRoute", {}) as Promise<{ thread: string; offered: boolean }>;
const offers = (f: DispatcherFixture) => f.notices().filter((notice) => notice.kind === "offer");

describe("rotation offer", () => {
  it("offers once per dispatcher at the threshold, never calls a model, and remembers Later across a restart", async () => {
    const f = await fixture();
    f.state.used = null;
    await f.idle(f.source);
    f.state.used = 399_999;
    await f.idle(f.source);
    expect((await route(f)).offered).toBe(false);
    f.state.used = 400_000;
    await Promise.all([f.idle(f.source), f.idle(f.source)]);
    expect(offers(f)).toHaveLength(1);
    expect(offers(f)[0]).toMatchObject({ offerFor: SOURCE, threadId: SOURCE });
    expect((await route(f)).offered).toBe(true);

    await f.rpc("dispatcherChoice", { thread: SOURCE, action: "later" });
    await f.reload();
    await f.idle(f.source);
    expect((await route(f)).offered).toBe(false);
    expect(f.spawns).toEqual([]);
    expect(f.messages).toEqual([]);
  });

  it("uses 80% of a small window and a configured threshold", async () => {
    const f = await fixture({ window: 258_400 });
    f.state.used = 206_719;
    await f.idle(f.source);
    expect((await route(f)).offered).toBe(false);
    f.state.used = 206_720;
    await f.idle(f.source);
    expect((await route(f)).offered).toBe(true);

    const g = await fixture({ control: { rotationThresholdTokens: 50_000 }, window: 1_000_000 });
    g.state.used = 49_999;
    await g.idle(g.source);
    expect((await route(g)).offered).toBe(false);
    g.state.used = 50_000;
    await g.idle(g.source);
    expect((await route(g)).offered).toBe(true);
  });

  it("makes no offer when rotation is turned off", async () => {
    const f = await fixture({ control: { rotationEnabled: false } });
    f.state.used = 900_000;
    await f.idle(f.source);
    expect(await route(f)).toMatchObject({ enabled: false, offered: false });
    expect(f.notices()).toEqual([]);
  });
});

describe("transfer", () => {
  it("starts in the same workspace with the dispatcher's provider and model, finishes after a confirmed handshake", async () => {
    const f = await fixture({ providerId: "prov-x", model: "model-x" });
    f.state.used = 400_000;
    await f.idle(f.source);
    expect((await route(f)).offered).toBe(true);
    await f.rpc("dispatcherChoice", { thread: SOURCE, action: "transfer" });
    expect(f.spawns).toHaveLength(1);
    const [spawn] = f.spawns;
    expect(spawn).toMatchObject({
      providerId: "prov-x",
      model: "model-x",
      reasoningLevel: "high",
      environment: { type: "reuse", environmentId: "env" },
    });
    expect(spawn?.prompt).toContain(`@thread:${SOURCE}#msg=51`);
    expect(JSON.stringify(spawn)).not.toMatch(/codex|gpt-/i);

    f.ready();
    await f.dispatcher.rotation.tick();
    expect((await route(f)).thread).toBe(NEXT);
    expect(f.spawns).toHaveLength(1);
    expect(f.candidate.title).toBe("Main dispatcher");
    expect(f.candidate.pinnedAt).toBe(2);
    const before = f.notices().length;
    await f.idle(f.source, "old");
    expect(f.notices()).toHaveLength(before);
  });

  it("takes provider and model from settings or the command, and requires both", async () => {
    const f = await fixture({ control: { rotationProvider: "prov-y", rotationModel: "model-y" } });
    await f.cli("transfer");
    expect(f.spawns[0]).toMatchObject({ providerId: "prov-y", model: "model-y" });
    await f.cli("cancel");

    const g = await fixture();
    expect(await g.cli("transfer", "prov-z")).toMatchObject({ exitCode: 1 });
    await g.cli("transfer", "prov-z", "model-z");
    expect(g.spawns[0]).toMatchObject({ providerId: "prov-z", model: "model-z" });
  });

  it("rejects a provider setting without a model", async () => {
    const f = await fixture();
    await expect(f.rpc("updateDispatcherControl", { rotationProvider: "prov-q" })).rejects.toThrow(/model/);
  });

  it("buffers messages during the handoff and delivers them to the new dispatcher", async () => {
    const f = await fixture();
    await f.cli("transfer");
    await f.dispatcher.rotation.deliver("first");
    await f.dispatcher.rotation.deliver("second");
    expect(f.messages).toEqual([]);
    f.ready();
    await f.reload();
    await f.dispatcher.rotation.tick();
    expect((await route(f)).thread).toBe(NEXT);
    expect(f.messages).toEqual([
      [NEXT, "first"],
      [NEXT, "second"],
    ]);
  });

  it("an early request waits for idle; a failed handshake keeps the source and its buffered messages", async () => {
    const f = await fixture();
    f.source.status = "active";
    await f.cli("transfer");
    await f.dispatcher.rotation.deliver("remember the dates");
    expect(f.spawns).toHaveLength(0);
    f.source.status = "idle";
    await f.idle(f.source);
    expect(f.spawns).toHaveLength(1);
    await f.idle(f.candidate, "File not found");
    expect((await route(f)).thread).toBe(SOURCE);
    expect(f.messages).toEqual([[SOURCE, "remember the dates"]]);
  });

  it("keeps the old route when the source got a new message during startup", async () => {
    const f = await fixture();
    await f.cli("transfer");
    f.state.outline.push({ role: "user", preview: "wait", messageSeq: 52 });
    await f.idle(f.candidate, f.ready());
    expect((await route(f)).thread).toBe(SOURCE);
  });

  it("can be cancelled before children start moving", async () => {
    const f = await fixture();
    await f.cli("transfer");
    expect(await f.cli("cancel")).toMatchObject({ exitCode: 0 });
    expect(f.dispatcher.rotation.busy()).toBe(false);
    expect(await f.cli("cancel")).toMatchObject({ stdout: expect.stringContaining("No transfer") });
  });

  it("resumes moving the same children after an interruption and keeps their groups", async () => {
    const f = await fixture();
    f.children.push(
      { ...f.source, id: "work", parentThreadId: SOURCE, archivedAt: null } as never,
      { ...f.source, id: "personal", parentThreadId: SOURCE, archivedAt: null } as never,
      { ...f.source, id: "grandchild", parentThreadId: "personal", archivedAt: null } as never,
      { ...f.source, id: "archived", parentThreadId: SOURCE, archivedAt: 1 } as never,
    );
    expect(await f.cli("task-group", "personal", "personal")).toMatchObject({ exitCode: 0 });
    expect(await f.cli("task-group", "grandchild", "personal")).toMatchObject({ exitCode: 1 });
    await f.cli("transfer");
    f.state.blockedChild = "personal";
    await f.idle(f.candidate, f.ready());
    expect((await route(f)).thread).toBe(SOURCE);
    expect(f.source.pinnedAt).toBe(1);
    expect(f.children[0]?.parentThreadId).toBe(NEXT);
    // Moving children raises parent-change events; the groups must survive them.
    await f.emit("experimental_thread.parentChanged", { thread: f.children[0], previousParentThreadId: SOURCE });

    f.state.blockedChild = undefined;
    await f.reload();
    await f.dispatcher.rotation.tick();
    expect(f.source.pinnedAt).toBeNull();
    expect(f.candidate.pinnedAt).toBe(2);
    expect(f.children.map((child) => child.parentThreadId)).toEqual([NEXT, NEXT, "personal", SOURCE]);
    expect(await f.rpc("getDispatcherGroups", null)).toMatchObject({
      thread: NEXT,
      categories: { personal: "personal" },
    });
  });
});
