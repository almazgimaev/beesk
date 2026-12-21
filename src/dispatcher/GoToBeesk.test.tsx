// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GoToBeesk } from "./GoToBeesk";
import { BROWSER_EVENTS } from "../sidebar/lib/browser-events";
import { thread } from "../sidebar/test-inbox";
import { renderSlot } from "../sidebar/test-slot";

const toastError = vi.fn();
vi.mock("../sidebar/lib/toast", () => ({ toast: { error: (message: string) => toastError(message) } }));

afterEach(() => {
  cleanup();
  toastError.mockReset();
});

function renderGo(dispatcher: string | null, overrides: Record<string, unknown> = {}) {
  return renderSlot(
    { component: GoToBeesk },
    { threadId: "task", projectId: "proj_personal", environment: null },
    {
      sidebarThreads: {
        status: "ready",
        projects: [],
        threads: [
          thread({ id: "disp", displayTitle: "Dispatcher", ...overrides }),
          thread({ id: "task", displayTitle: "Task" }),
        ],
      },
      rpc: {
        getDispatcherGroups: () => ({
          thread: dispatcher,
          categories: {},
          labels: { work: "Work", personal: "Personal" },
          defaultGroup: "work",
        }),
      },
    },
  );
}
const fire = () => window.dispatchEvent(new CustomEvent(BROWSER_EVENTS.goToBeesk, { cancelable: true }));

it("opens the current dispatcher from another thread", async () => {
  const rendered = renderGo("disp");
  await vi.waitFor(() => {
    fire();
    expect(rendered.navigateCalls).toEqual([{ method: "toThread", threadId: "disp", options: undefined }]);
  });
});

it("shows a toast and does not navigate without a dispatcher", async () => {
  const rendered = renderGo(null);
  await new Promise((resolve) => setTimeout(resolve, 50));
  fire();
  expect(rendered.navigateCalls).toEqual([]);
  expect(toastError).toHaveBeenCalledWith("Beesk: no current dispatcher");
});

it("asks the server once to ensure a dispatcher while the Beesk list is mounted, and not again on remount", async () => {
  const ensure = vi.fn(() => ({ created: true, thread: "disp" }));
  const group = () => ({
    thread: "disp",
    categories: {},
    labels: { work: "Work", personal: "Personal" },
    defaultGroup: "work",
  });
  const mount = () =>
    renderSlot(
      { component: GoToBeesk },
      { threadId: "task", projectId: "proj_personal", environment: null },
      {
        sidebarThreads: { status: "ready", projects: [], threads: [thread({ id: "disp", displayTitle: "D" })] },
        rpc: { getDispatcherGroups: group, ensureDispatcher: ensure },
      },
    );
  mount();
  await vi.waitFor(() => expect(ensure).toHaveBeenCalledTimes(1));
  cleanup();
  mount();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(ensure).toHaveBeenCalledTimes(1);
});
