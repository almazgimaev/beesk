import { describe, expect, it } from "vitest";
import { parseFence } from "./TaskBlock";
import { ago } from "./TaskStripParts";

describe("parseFence", () => {
  it("reads thread id, name and body", () => {
    expect(parseFence("thr_abc123 Benchmark run\nBody **text**\nmore")).toEqual({
      threadId: "thr_abc123",
      name: "Benchmark run",
      body: "Body **text**\nmore",
    });
  });
  it("defaults the name when only the id is given", () => {
    expect(parseFence("thr_abc123")).toMatchObject({ threadId: "thr_abc123", name: "Task", body: "" });
  });
  it("a first line without a thread id is a neutral note", () => {
    expect(parseFence("General notes\nbody")).toEqual({ threadId: null, name: "General notes", body: "body" });
    expect(parseFence("")).toMatchObject({ threadId: null, name: "Notes" });
    expect(parseFence("thr_ABC x").threadId).toBeNull();
  });
});

describe("ago", () => {
  it("uses minutes, hours, then days", () => {
    const now = Date.UTC(2026, 0, 10);
    expect(ago(now - 5 * 60_000, now)).toBe("5m");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3h");
    expect(ago(now - 72 * 3_600_000, now)).toBe("3d");
    expect(ago(now + 60_000, now)).toBe("0m");
  });
});
