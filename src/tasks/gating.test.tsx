// @vitest-environment jsdom
import { cleanup, render, renderHook } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBeeskListPresence } from "../sidebar/lib/list-presence";

// Beesk draws and writes nothing unless it is the selected thread list.
const { useTaskColors, call } = vi.hoisted(() => ({
  useTaskColors: vi.fn(),
  call: vi.fn(() => Promise.resolve({ color: "c1" })),
}));

vi.mock("./bb-sdk", () => ({
  useTaskColors,
  useThread: () => ({ status: "ready", thread: { parentThreadId: "thr_parent" } }),
  useSidebarThreads: () => ({
    threads: [{ id: "thr_kid", parentThreadId: "thr_parent", displayTitle: "Kid", updatedAt: "2026-01-01T00:00:00Z" }],
  }),
  isWorking: () => false,
}));
vi.mock("./useTaskGroups", () => ({
  useTaskGroups: () => ({ labels: { work: "Work", personal: "Personal" }, categories: {}, defaultGroup: "work" }),
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  Markdown: ({ content }: { content: string }) => <p>{content}</p>,
  useRpc: () => ({ call }),
  useBbNavigate: () => ({ toThread: vi.fn() }),
}));

import { TaskBlock } from "./TaskBlock";
import { TaskStrip } from "./TaskStrip";

type BlockProps = ComponentProps<typeof TaskBlock>;

const Original = () => <pre data-testid="original" />;
const fence = (message = "thr_parent") =>
  render(
    <TaskBlock
      {...({ code: "thr_kid Kid\nbody", message: { threadId: message }, Original } as unknown as BlockProps)}
    />,
  );

afterEach(cleanup);
beforeEach(() => {
  useTaskColors.mockReset();
  useTaskColors.mockReturnValue({ thr_kid: { color: "c1" } });
  call.mockClear();
});

describe("task fence", () => {
  it("falls back to bb's block, reads nothing and claims nothing when Beesk is not selected", () => {
    useTaskColors.mockReturnValue({});
    const view = fence();
    expect(view.getByTestId("original")).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
    expect(useTaskColors.mock.calls.every(([keys]) => keys.length === 0)).toBe(true);
  });

  it("paints and claims when Beesk is selected", () => {
    useTaskColors.mockReturnValue({});
    const list = renderHook(() => useBeeskListPresence());
    const view = fence();
    expect(view.queryByTestId("original")).toBeNull();
    expect(call).toHaveBeenCalledWith("claimTaskColor", { threadId: "thr_kid" });
    list.unmount();
  });
});

describe("header strip", () => {
  const strip = () =>
    render(<TaskStrip {...({ threadId: "thr_parent" } as unknown as ComponentProps<typeof TaskStrip>)} />);

  it("renders nothing and queries no colours when Beesk is not selected", () => {
    const view = strip();
    expect(view.container.innerHTML).toBe("");
    expect(useTaskColors.mock.calls.every(([keys]) => keys.length === 0)).toBe(true);
  });

  it("draws when Beesk is selected", () => {
    const list = renderHook(() => useBeeskListPresence());
    const view = strip();
    expect(view.getByRole("region", { name: "Tasks" })).toBeTruthy();
    expect(useTaskColors).toHaveBeenCalledWith(["thr_kid"]);
    list.unmount();
  });
});
