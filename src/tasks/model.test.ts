import { describe, expect, it } from "vitest";
import { type ModelContext, type ModelThread, buildSections, flatten, parseState } from "./model";

let n = 0;
function t(p: Partial<ModelThread> & { id: string }): ModelThread {
  return {
    parentThreadId: "thr_root",
    displayTitle: p.id,
    isHidden: false,
    isArchived: false,
    updatedAt: ++n,
    hasPendingInteraction: false,
    indicator: "none",
    indicatorLabel: null,
    ...p,
  };
}
const ctx = (groups: Partial<ModelContext["groups"]> = {}): ModelContext => ({
  groups: { categories: {}, defaultGroup: "work", ...groups },
  isWorking: (x) => x.indicator === "runtime",
});
const ids = (nodes: { thread: { id: string } }[]) => nodes.map((x) => x.thread.id);

describe("task sections", () => {
  it("an explicit group wins over the auto rule", () => {
    const s = buildSections([t({ id: "a" }), t({ id: "b" })], "thr_root", ctx({ categories: { a: "personal" } }));
    expect(ids(s.work.tasks)).toEqual(["b"]);
    expect(ids(s.personal.tasks)).toEqual(["a"]);
  });

  it("auto: children without a group go to the default group", () => {
    const threads = [t({ id: "x" }), t({ id: "y" }), t({ id: "z" })];
    const work = buildSections(threads, "thr_root", ctx({ categories: { z: "personal" } }));
    expect([work.work.total, work.personal.total]).toEqual([2, 1]);
    const personal = buildSections(threads, "thr_root", ctx({ defaultGroup: "personal", categories: { z: "work" } }));
    expect([personal.work.total, personal.personal.total]).toEqual([1, 2]);
  });

  it("names of projects or sections never decide the group", () => {
    const threads = [{ ...t({ id: "p" }), projectId: "personal", sectionId: "Personal" }];
    expect(buildSections(threads, "thr_root", ctx()).work.total).toBe(1);
  });

  it("order: needs input, running, error, idle; then most recent", () => {
    const s = buildSections(
      [
        t({ id: "idle_old" }),
        t({ id: "err", indicator: "unread-error" }),
        t({ id: "run", indicator: "runtime" }),
        t({ id: "ask", hasPendingInteraction: true }),
        t({ id: "idle_new" }),
      ],
      "thr_root",
      ctx(),
    );
    expect(ids(s.work.tasks)).toEqual(["ask", "run", "err", "idle_new", "idle_old"]);
    expect(s.work.running).toBe(1);
    expect(s.work.input).toBe(1);
  });

  it("queued-failed counts as error and waiting-for-input as input", () => {
    const s = buildSections(
      [t({ id: "q", indicator: "queued-failed" }), t({ id: "w", indicator: "waiting-for-input" })],
      "thr_root",
      ctx(),
    );
    expect(s.work.tasks.map((x) => [x.thread.id, x.state])).toEqual([
      ["w", "input"],
      ["q", "error"],
    ]);
  });

  it("nested: a grandchild inherits the group and lifts its parent's state", () => {
    const s = buildSections(
      [t({ id: "parent" }), t({ id: "kid", parentThreadId: "parent", indicator: "runtime" })],
      "thr_root",
      ctx({ categories: { parent: "personal" } }),
    );
    expect(s.personal.tasks[0]?.state).toBe("running");
    expect(s.personal.running).toBe(1);
    expect(flatten(s.personal.tasks).map((x) => [x.thread.id, x.depth])).toEqual([
      ["parent", 1],
      ["kid", 2],
    ]);
  });

  it("hidden, archived and unrelated threads are skipped; cycles stop", () => {
    const s = buildSections(
      [
        t({ id: "h", isHidden: true }),
        t({ id: "ar", isArchived: true }),
        t({ id: "other", parentThreadId: "thr_x" }),
        t({ id: "c1" }),
        t({ id: "c2", parentThreadId: "c1" }),
        t({ id: "thr_root", parentThreadId: "c2" }),
      ],
      "thr_root",
      ctx(),
    );
    expect(ids(flatten(s.work.tasks))).toEqual(["c1", "c2"]);
  });

  it("empty input gives empty sections", () => {
    const s = buildSections([], "thr_root", ctx());
    expect(s.work.total + s.personal.total).toBe(0);
  });
});

describe("strip state", () => {
  it("parses defensively", () => {
    expect(parseState(null)).toEqual({ section: "work", expanded: false });
    expect(parseState("{bad")).toEqual({ section: "work", expanded: false });
    expect(parseState("null")).toEqual({ section: "work", expanded: false });
    expect(parseState('{"section":"personal","expanded":true}')).toEqual({ section: "personal", expanded: true });
    expect(parseState('{"section":"x","expanded":"yes"}')).toEqual({ section: "work", expanded: false });
  });
});
