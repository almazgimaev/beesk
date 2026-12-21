import { describe, expect, it } from "vitest";
import type { ThreadLimitState } from "./contract";
import { keepIfSameRows } from "./same-limit-rows";

const limit = (resetsAt: number): ThreadLimitState => ({
  message: "limit",
  resetsAt,
  timeZone: "UTC",
  scheduled: { id: "c1", sendAt: resetsAt + 1, failed: false },
  retry: null,
});

describe("keepIfSameRows", () => {
  it("keeps the previous object for an equal answer, however it was built", () => {
    const previous = { a: limit(10), b: null };
    expect(keepIfSameRows(previous, { a: limit(10), b: null })).toBe(previous);
    expect(keepIfSameRows({}, {})).toEqual({});
  });

  it("keeps the previous empty object when nothing is limited", () => {
    const previous = {};
    expect(keepIfSameRows(previous, {})).toBe(previous);
  });

  it("returns the new rows when a value, a key or a nested field differs", () => {
    const previous = { a: limit(10), b: null };
    const changed = { a: limit(11), b: null };
    expect(keepIfSameRows(previous, changed)).toBe(changed);
    const extra = { a: limit(10), b: null, c: null };
    expect(keepIfSameRows(previous, extra)).toBe(extra);
    const cleared = { a: null, b: null };
    expect(keepIfSameRows(previous, cleared)).toBe(cleared);
    const retried = { a: { ...limit(10), retry: { id: "r", sendAt: 5, failed: false } }, b: null };
    expect(keepIfSameRows(previous, retried)).toBe(retried);
  });
});
