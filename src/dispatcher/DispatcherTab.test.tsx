// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DispatcherTab } from "./DispatcherTab";
import { thread } from "../sidebar/test-inbox";
import { renderSlot } from "../sidebar/test-slot";

afterEach(cleanup);

const slot = { component: DispatcherTab };
const props = (threadId: string) => ({ threadId, projectId: "proj_personal", environment: null });

function renderTab(current: string, dispatcher: string, overrides: Record<string, unknown> = {}) {
  return renderSlot(slot, props(current), {
    sidebarThreads: {
      status: "ready",
      projects: [],
      threads: [
        thread({ id: "old", displayTitle: "Dispatcher", isPinned: true, pinnedAt: 1 }),
        thread({ id: "new", displayTitle: "Dispatcher", isPinned: true, pinnedAt: 2 }),
        thread({ id: "task", displayTitle: "Task", parentThreadId: dispatcher, ...overrides }),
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
  });
}

it("jumps to the current dispatcher from another thread and keeps that thread's title", async () => {
  const rendered = renderTab("task", "old");
  const tab = await screen.findByRole("link", { name: "Beesk" });
  expect(screen.getByText("Task")).toBeDefined();
  expect(tab.getAttribute("aria-current")).toBeNull();
  fireEvent.click(tab);
  expect(rendered.navigateCalls).toEqual([{ method: "toThread", threadId: "old", options: undefined }]);
});

it("leaves Cmd/Ctrl/Shift/Alt and middle clicks to the browser instead of jumping in place", async () => {
  const rendered = renderTab("task", "old");
  const tab = await screen.findByRole("link", { name: "Beesk" });
  // body sits above React's root, so it sees whether the handler took the click.
  const prevented: boolean[] = [];
  const watch = (event: Event) => prevented.push(event.defaultPrevented);
  document.body.addEventListener("click", watch);
  try {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      fireEvent.click(tab, init);
    }
    expect(prevented).toEqual([false, false, false, false, false]);
    expect(rendered.navigateCalls).toEqual([]);
    // Cmd/Ctrl fall through to bb's own link handling (a split), not an in-place jump.
    expect(rendered.linkCalls.map((call) => call.split)).toEqual([true, true]);
    fireEvent.click(tab);
    expect(prevented.at(-1)).toBe(true);
    expect(rendered.navigateCalls).toHaveLength(1);
  } finally {
    document.body.removeEventListener("click", watch);
  }
});

it("is the only content on the dispatcher thread, without an unpin button", async () => {
  const rendered = renderTab("old", "old");
  const tab = await screen.findByRole("link", { name: "Beesk" });
  expect(tab.getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.click(tab);
  expect(rendered.navigateCalls).toEqual([]);
});

it("follows the dispatcher after a rotation", async () => {
  renderTab("task", "old").unmount();
  const rendered = renderTab("task", "new");
  fireEvent.click(await screen.findByRole("link", { name: "Beesk" }));
  expect(rendered.navigateCalls.map((call) => ("threadId" in call ? call.threadId : null))).toEqual(["new"]);
});

it("shows only the thread title when the dispatcher is unknown or archived", async () => {
  renderTab("task", "missing");
  expect(await screen.findByText("Task")).toBeDefined();
  expect(screen.queryByRole("link")).toBeNull();
});

it("keeps the label in the DOM for narrow headers and hides the decorative mark from assistive tech", async () => {
  renderTab("task", "old");
  const tab = await screen.findByRole("link", { name: "Beesk" });
  expect(tab.querySelector(".bb-beesk-label")?.textContent).toBe("Beesk");
  expect(tab.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(document.querySelector("style")?.textContent).toContain(":focus-visible");
});
