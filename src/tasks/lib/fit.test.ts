import { describe, expect, it } from "vitest";
import { fitCount } from "./fit";

describe("fitCount", () => {
  it("all fit", () => expect(fitCount([80, 80, 80], 300)).toBe(3));
  it("overflow reserves +N", () => expect(fitCount([80, 80, 80, 80], 300)).toBe(3));
  it("narrow keeps one", () => expect(fitCount([200, 80], 120)).toBe(1));
  it("empty", () => expect(fitCount([], 100)).toBe(0));
});
