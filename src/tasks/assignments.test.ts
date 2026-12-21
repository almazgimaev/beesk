import { describe, expect, it } from "vitest";
import { type Assignments, holderOf, pickColor } from "./assignments";
import { TASK_COLORS } from "./palette";

const at = (color: (typeof TASK_COLORS)[number]) => ({ color, assignedAt: "2026-01-01T00:00:00.000Z" });

describe("pickColor", () => {
  it("starts with c1 and walks the palette in order while colours are free", () => {
    const all: Assignments = {};
    for (const [i, color] of TASK_COLORS.entries()) {
      expect(pickColor(all)).toBe(color);
      all[`thr_${i}`] = at(color);
    }
  });

  it("shares the least-used colour once all eight are taken", () => {
    const all: Assignments = Object.fromEntries(TASK_COLORS.map((color, i) => [`thr_${i}`, at(color)]));
    all.thr_extra = at("c1");
    expect(pickColor(all)).toBe("c2");
  });
});

describe("pickColor with an archive", () => {
  it("prefers colours that are neither live nor archived, then falls back to the least-used", () => {
    expect(pickColor({}, { thr_old: "c1" })).toBe("c2");
    expect(pickColor({ thr_a: at("c2") }, { thr_old: "c1" })).toBe("c3");
    const all: Assignments = Object.fromEntries(TASK_COLORS.slice(1).map((color, i) => [`thr_${i}`, at(color)]));
    expect(pickColor(all, { thr_old: "c1" })).toBe("c1");
  });
});

describe("holderOf", () => {
  it("names another holder, never the thread itself", () => {
    const all: Assignments = { thr_a: at("c3") };
    expect(holderOf(all, "c3", "thr_b")).toBe("thr_a");
    expect(holderOf(all, "c3", "thr_a")).toBeUndefined();
    expect(holderOf(all, "c4", "thr_b")).toBeUndefined();
  });
});
