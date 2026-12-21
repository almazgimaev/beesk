import { afterEach, describe, expect, it } from "vitest";
import plugin from "../../server";
import { createTasksServer } from "./server-tasks";
import { createFakePluginHost, disposers } from "../sidebar/test-server";
import { KV_ARCHIVE, KV_ASSIGNMENTS, TASK_COLORS } from "./palette";

afterEach(async () => {
  await Promise.all(disposers.splice(0).map((dispose) => dispose()));
});

async function load() {
  const { bb, harness } = createFakePluginHost({ pluginId: "beesk" });
  await plugin(bb);
  disposers.push(() => harness.lifecycle.dispose());
  return { bb, behavior: harness.behavior };
}
type Loaded = Awaited<ReturnType<typeof load>>;

const cli = (h: Loaded, ...argv: string[]) => h.behavior.runCli(["tasks", ...argv]);
const colors = (h: Loaded, ...keys: string[]) => h.behavior.callRpc("getTaskColors", { keys });

describe("task colours: RPC", () => {
  it("claims the first free colour once and keeps it", async () => {
    const h = await load();
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_a" })).toEqual({ color: "c1" });
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_b" })).toEqual({ color: "c2" });
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_a" })).toEqual({ color: "c1" });
    expect(await colors(h, "thr_a", "thr_b", "thr_none")).toEqual({
      thr_a: { color: "c1" },
      thr_b: { color: "c2" },
      thr_none: null,
    });
  });

  it("two claims at once never take the same free colour", async () => {
    const h = await load();
    const claimed = await Promise.all(
      ["thr_a", "thr_b", "thr_c", "thr_d"].map((threadId) => h.behavior.callRpc("claimTaskColor", { threadId })),
    );
    expect(new Set(claimed.map((entry) => (entry as { color: string }).color)).size).toBe(4);
  });

  it("shares the least-used colour when all eight are taken, and nobody loses theirs", async () => {
    const h = await load();
    for (const [i] of TASK_COLORS.entries()) await h.behavior.callRpc("claimTaskColor", { threadId: `thr_${i}` });
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_extra" })).toEqual({ color: "c1" });
    expect(await colors(h, "thr_0")).toEqual({ thr_0: { color: "c1" } });
  });

  it("rejects ids that are not thread ids", async () => {
    const h = await load();
    await expect(h.behavior.callRpc("claimTaskColor", { threadId: "nope" })).rejects.toThrow();
  });
});

describe("bb beesk tasks", () => {
  it("assigns, lists and refuses a colour another thread holds", async () => {
    const h = await load();
    expect(await cli(h, "assign", "thr_a")).toMatchObject({ exitCode: 0, stdout: "thr_a -> c1 Sky\n" });
    expect(await cli(h, "assign", "thr_b", "c3")).toMatchObject({ exitCode: 0, stdout: "thr_b -> c3 Sage\n" });
    const refused = await cli(h, "assign", "thr_c", "c3");
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("already used by thr_b");
    expect(await cli(h, "assign", "thr_c", "c9")).toMatchObject({ exitCode: 1 });
    expect(await cli(h, "assign", "bad-id")).toMatchObject({ exitCode: 1 });
    // The colour a thread already holds can be re-assigned to it.
    expect(await cli(h, "assign", "thr_b", "c3")).toMatchObject({ exitCode: 0 });

    expect(await cli(h, "list")).toMatchObject({ stdout: "c1  Sky\tthr_a\nc3  Sage\tthr_b\n" });
    const json = JSON.parse((await cli(h, "list", "--json")).stdout ?? "");
    expect(json).toMatchObject({ total: 2, offset: 0, nextOffset: null });
    expect(json.entries.thr_a.color).toBe("c1");
  });

  it("pages the list and bounds the page size", async () => {
    const h = await load();
    for (const id of ["thr_a", "thr_b", "thr_c"]) await cli(h, "assign", id);
    const first = JSON.parse((await cli(h, "list", "--json", "--limit", "2")).stdout ?? "");
    expect(Object.keys(first.entries)).toEqual(["thr_a", "thr_b"]);
    expect(first.nextOffset).toBe(2);
    const text = await cli(h, "list", "--limit", "2");
    expect(text.stdout).toContain("next page: --offset 2");
    expect(
      JSON.parse((await cli(h, "list", "--json", "--limit", "2", "--offset", "2")).stdout ?? "").nextOffset,
    ).toBeNull();
    expect((await cli(h, "list", "--limit", "9999")).exitCode).not.toBe(0);
    expect(await cli(h, "list", "--offset", "50")).toMatchObject({ stdout: "No entries at offset 50; 3 in all\n" });
  });

  it("release archives (old blocks keep the colour); assigning again leaves the archive", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    expect(await cli(h, "release", "thr_a")).toMatchObject({ stdout: "Released thr_a\n" });
    expect(await cli(h, "release", "thr_a")).toMatchObject({ stdout: "thr_a had no colour\n" });
    expect(await colors(h, "thr_a")).toEqual({ thr_a: { color: "c1", archived: true } });
    expect(await cli(h, "list")).toMatchObject({ stdout: "No colours yet\n" });
    expect(await cli(h, "list", "--archive")).toMatchObject({ stdout: "c1  Sky\tthr_a\n" });
    // The next task skips the archived colour while untouched ones remain.
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_b" })).toEqual({ color: "c2" });
    await cli(h, "assign", "thr_a", "c1");
    expect(await colors(h, "thr_a")).toEqual({ thr_a: { color: "c1" } });
    expect(await cli(h, "list", "--archive")).toMatchObject({ stdout: "No released colours\n" });
  });

  it("forget drops colour and archive; reset releases everything into the archive", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    await cli(h, "assign", "thr_b");
    await cli(h, "release", "thr_a");
    await cli(h, "forget", "thr_a");
    expect(await colors(h, "thr_a")).toEqual({ thr_a: null });
    expect(await cli(h, "reset")).toMatchObject({ stdout: "Released 1 colour (old blocks keep theirs)\n" });
    expect(await colors(h, "thr_b")).toEqual({ thr_b: { color: "c2", archived: true } });
  });

  it("forget reports whether anything was dropped", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    expect(await cli(h, "forget", "thr_a")).toMatchObject({ stdout: "Forgot thr_a (colour and archive)\n" });
    expect(await cli(h, "forget", "thr_a")).toMatchObject({ stdout: "thr_a had no colour or archive entry\n" });
  });

  it("a new task skips a colour still held in the archive", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    await cli(h, "release", "thr_a");
    expect(await h.behavior.callRpc("claimTaskColor", { threadId: "thr_b" })).toEqual({ color: "c2" });
  });

  it("forgets a deleted thread", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    await createTasksServer(h.bb).forgetThread("thr_a");
    expect(await colors(h, "thr_a")).toEqual({ thr_a: null });
  });

  it("keeps its state under Beesk's own kv keys and survives malformed entries", async () => {
    const h = await load();
    await cli(h, "assign", "thr_a");
    expect(await h.bb.storage.kv.get(KV_ASSIGNMENTS)).toMatchObject({ thr_a: { color: "c1" } });
    expect(await h.bb.storage.kv.get("assignments")).toBeUndefined();
    await h.bb.storage.kv.set(KV_ASSIGNMENTS, {
      thr_a: { color: "c1", assignedAt: "x" },
      thr_bad: { color: "red" },
      thr_x: 5,
    });
    await h.bb.storage.kv.set(KV_ARCHIVE, { thr_old: "c4", thr_bad: "red" });
    expect(await colors(h, "thr_a", "thr_bad", "thr_old")).toEqual({
      thr_a: { color: "c1" },
      thr_bad: null,
      thr_old: { color: "c4", archived: true },
    });
  });
});
