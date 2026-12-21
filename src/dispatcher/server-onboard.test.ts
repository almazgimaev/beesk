import { afterEach, describe, expect, it } from "vitest";
import { type DispatcherFixture, dispatcherFixture, NEXT, SOURCE } from "./test-dispatcher";
import { AUTO_THREAD_PROMPT } from "./server-onboard";

const open: DispatcherFixture[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((fixture) => fixture.dispose()));
});

async function clean(options: Parameters<typeof dispatcherFixture>[0] = {}) {
  const fixture = await dispatcherFixture({ chosen: false, ...options });
  open.push(fixture);
  fixture.candidate.pinnedAt = null;
  fixture.candidate.updatedAt = 10;
  return fixture;
}

describe("setting a dispatcher pins it", () => {
  it("pins an unpinned thread (RPC and CLI), leaves a pinned one alone", async () => {
    const fixture = await clean();
    fixture.source.pinnedAt = null;
    await fixture.rpc("setDispatcher", { threadId: SOURCE });
    expect(fixture.pins).toEqual([SOURCE]);
    expect(fixture.source.pinnedAt).not.toBeNull();

    await fixture.cli("clear");
    expect(fixture.source.pinnedAt).not.toBeNull(); // clear does not unpin
    expect(fixture.pins).toEqual([SOURCE]);

    await fixture.cli("set", SOURCE);
    expect(fixture.pins).toEqual([SOURCE]); // already pinned: no second pin

    fixture.source.pinnedAt = null;
    await fixture.cli("set", SOURCE); // same dispatcher, now unpinned
    expect(fixture.pins).toEqual([SOURCE, SOURCE]);
  });
});

describe("ensureDispatcher", () => {
  it("creates one pinned thread titled Beesk with a hello prompt, and sets it", async () => {
    const fixture = await clean();
    const result = await fixture.rpc("ensureDispatcher", {});
    expect(result).toEqual({ created: true, thread: NEXT });
    expect(fixture.spawns).toHaveLength(1);
    expect(fixture.spawns[0]).toMatchObject({
      projectId: "proj",
      title: "Beesk",
      prompt: AUTO_THREAD_PROMPT,
      environment: { type: "project-default" },
    });
    expect(fixture.pins).toEqual([NEXT]);
    expect(fixture.dispatcher.store.thread()).toBe(NEXT);
    expect(fixture.candidate.pinnedAt).not.toBeNull();
  });

  it("is idempotent: a second call creates nothing", async () => {
    const fixture = await clean();
    await fixture.rpc("ensureDispatcher", {});
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toEqual({ created: false, thread: NEXT });
    expect(fixture.spawns).toHaveLength(1);
  });

  it("concurrent calls make one thread", async () => {
    const fixture = await clean();
    const results = (await Promise.all([1, 2, 3, 4].map(() => fixture.rpc("ensureDispatcher", {})))) as Array<{
      created: boolean;
    }>;
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(fixture.spawns).toHaveLength(1);
  });

  it("does nothing when a dispatcher is already set", async () => {
    const fixture = await clean();
    await fixture.rpc("setDispatcher", { threadId: SOURCE });
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toEqual({ created: false, thread: SOURCE });
    expect(fixture.spawns).toHaveLength(0);
  });

  it("never recreates after an explicit clear; choosing a dispatcher turns it back on", async () => {
    const fixture = await clean();
    await fixture.rpc("ensureDispatcher", {});
    await fixture.cli("clear");
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toEqual({ created: false, thread: null });
    expect(fixture.spawns).toHaveLength(1);
    expect(fixture.dispatcher.store.read().thread).toBeNull();

    await fixture.cli("set", SOURCE);
    await fixture.rpc("setDispatcher", { threadId: null }); // the settings Clear button
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toMatchObject({ created: false });
    await fixture.cli("set", SOURCE);
    fixture.state.gone.add(SOURCE);
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toMatchObject({ created: true, thread: NEXT });
    expect(fixture.spawns).toHaveLength(2);
  });

  it("recreates once when the stored dispatcher was deleted, without unpinning it", async () => {
    const fixture = await clean({ chosen: true });
    fixture.state.gone.add(SOURCE);
    const results = (await Promise.all([1, 2, 3].map(() => fixture.rpc("ensureDispatcher", {})))) as Array<{
      created: boolean;
    }>;
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(fixture.spawns).toHaveLength(1);
    expect(fixture.dispatcher.store.thread()).toBe(NEXT);
    expect(fixture.source.pinnedAt).not.toBeNull();
  });

  it("treats an archived dispatcher as none and recreates", async () => {
    const fixture = await clean({ chosen: true });
    fixture.source.archivedAt = 5;
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toEqual({ created: true, thread: NEXT });
  });

  it("does nothing, and sets no flag, when there is no project; works once one exists", async () => {
    const projects: Array<{ id: string }> = [];
    const fixture = await clean({ projects });
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toEqual({ created: false, thread: null });
    expect(fixture.spawns).toHaveLength(0);
    projects.push({ id: "proj" });
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toMatchObject({ created: true });
  });

  it("picks the project of the most recently updated thread, else the first project", async () => {
    const fixture = await clean({ projects: [{ id: "first" }, { id: "proj" }] });
    await fixture.rpc("ensureDispatcher", {});
    expect(fixture.spawns[0]?.projectId).toBe("proj"); // the candidate thread lives in `proj`
    const fallback = await clean({ projects: [{ id: "first" }, { id: "second" }] });
    await fallback.rpc("ensureDispatcher", {});
    expect(fallback.spawns[0]?.projectId).toBe("first"); // no listed thread belongs to a known project
  });

  it("a failed spawn sets no flag, so the next call retries", async () => {
    const fixture = await clean();
    fixture.state.spawnError = "lost";
    await expect(fixture.rpc("ensureDispatcher", {})).rejects.toThrow();
    fixture.state.spawnError = null;
    await expect(fixture.rpc("ensureDispatcher", {})).resolves.toMatchObject({ created: true });
  });
});
