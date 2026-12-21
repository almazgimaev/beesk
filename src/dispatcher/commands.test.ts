// @vitest-environment jsdom
import type { PluginCommandContext, PluginCommandRegistration } from "@get-bb/plugin-sdk/app";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useBeeskListPresence } from "../sidebar/lib/list-presence";
import { registerDispatcherCommands } from "./commands";

function commands() {
  const registered = new Map<string, PluginCommandRegistration>();
  registerDispatcherCommands({ register: (command) => registered.set(command.id, command) });
  return registered;
}
const context = (threadId: string | null) => ({ threadId, projectId: null }) as PluginCommandContext;

describe("dispatcher commands", () => {
  it("claim the Mod+Shift+B chord only while the Beesk list is mounted", () => {
    const registered = commands();
    const go = registered.get("beesk-go-to-beesk")!;
    const set = registered.get("beesk-set-dispatcher")!;
    expect(go.defaultShortcut).toEqual({ key: "b", mod: true, shift: true });
    expect(go.isAvailable!(context("thr_1"))).toBe(false);
    expect(set.isAvailable!(context("thr_1"))).toBe(false);

    const list = renderHook(() => useBeeskListPresence());
    expect(go.isAvailable!(context(null))).toBe(true);
    expect(set.isAvailable!(context("thr_1"))).toBe(true);
    expect(set.isAvailable!(context(null))).toBe(false);
    list.unmount();
    expect(go.isAvailable!(context("thr_1"))).toBe(false);
  });
});
