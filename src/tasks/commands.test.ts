// @vitest-environment jsdom
import type { PluginCommandContext, PluginCommandRegistration } from "@get-bb/plugin-sdk/app";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useBeeskListPresence } from "../sidebar/lib/list-presence";
import { registerTaskCommands } from "./commands";
import { isStripMounted, markStripMounted } from "./lib/strip-store";

function commands() {
  const registered = new Map<string, PluginCommandRegistration>();
  registerTaskCommands({ register: (command) => registered.set(command.id, command) });
  return registered;
}
const context = (threadId: string | null) => ({ threadId, projectId: null }) as PluginCommandContext;

describe("task commands", () => {
  it("are unavailable unless Beesk's list is mounted AND the strip shows in that thread", () => {
    const registered = commands();
    const toggle = registered.get("beesk-tasks-toggle-list")!;
    const unmark = markStripMounted("thr_d");
    expect(toggle.isAvailable!(context("thr_d"))).toBe(false); // strip mounted, Beesk not selected

    const list = renderHook(() => useBeeskListPresence());
    expect(toggle.isAvailable!(context("thr_d"))).toBe(true);
    expect(toggle.isAvailable!(context("thr_other"))).toBe(false);
    expect(toggle.isAvailable!(context(null))).toBe(false);
    list.unmount();
    expect(toggle.isAvailable!(context("thr_d"))).toBe(false);
    unmark();
  });

  it("never claim a default shortcut", () => {
    for (const command of commands().values()) expect(command.defaultShortcut).toBeUndefined();
  });
});

describe("strip mount ref count", () => {
  it("stays mounted until every strip for the thread is gone", () => {
    const first = markStripMounted("thr_x");
    const second = markStripMounted("thr_x");
    first();
    expect(isStripMounted("thr_x")).toBe(true);
    second();
    expect(isStripMounted("thr_x")).toBe(false);
    second(); // a repeated cleanup must not go negative or throw
    expect(isStripMounted("thr_x")).toBe(false);
  });
});
