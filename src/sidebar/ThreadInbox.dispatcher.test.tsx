// @vitest-environment jsdom
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderSlot } from "./test-slot";
import { defaultSidebarSettings, inbox, listProps, loadInboxApp, thread } from "./test-inbox";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());
await loadInboxApp();

const labels = { work: "Work", personal: "Personal" };

function renderDispatcher(
  id: string,
  groups: Partial<{
    labels: typeof labels;
    defaultGroup: "work" | "personal";
    categories: Record<string, "work" | "personal">;
  }> = {},
) {
  return renderSlot(inbox, listProps, {
    sidebarThreads: {
      status: "ready",
      projects: [],
      threads: [
        thread({ id, title: "Dispatcher", isPinned: true, pinnedAt: 1 }),
        thread({ id: "second-pin", title: "Other pin", isPinned: true, pinnedAt: 2 }),
        thread({ id: "work", title: "Demo", parentThreadId: id }),
        thread({ id: "personal", title: "Blog", parentThreadId: id }),
        thread({ id: "unrelated", title: "Other task", parentThreadId: "second-pin" }),
      ],
    },
    rpc: {
      getSidebarSettings: () => defaultSidebarSettings,
      listLifecycle: () => ({ rows: [] }),
      getDispatcherGroups: () => ({
        thread: id,
        categories: { personal: "personal" },
        labels,
        defaultGroup: "work",
        ...groups,
      }),
    },
  });
}

it("groups only the current dispatcher and retains separate collapse state through a rotation", async () => {
  const old = renderDispatcher("old");
  const personal = await screen.findByRole("button", { name: /Personal/ });
  const work = screen.getByRole("list", { name: "Work" });
  expect(within(work).getByRole("link", { name: /Demo/ })).toBeDefined();
  expect(within(screen.getByRole("list", { name: "Personal" })).getByRole("link", { name: /Blog/ })).toBeDefined();

  fireEvent.click(personal);
  expect(personal.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("link", { name: /Blog/ })).toBeNull();
  expect(within(work).getByRole("link", { name: /Demo/ })).toBeDefined();
  expect(screen.getAllByRole("button", { name: /Personal/ })).toHaveLength(1);
  old.unmount();

  renderDispatcher("new");
  const nextPersonal = await screen.findByRole("button", { name: /Personal/ });
  expect(nextPersonal.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(nextPersonal);
  fireEvent.click(screen.getByRole("button", { name: /Work/ }));
  expect(screen.queryByRole("link", { name: /Demo/ })).toBeNull();
  expect(screen.getByRole("link", { name: /Blog/ })).toBeDefined();
});

it("uses the user's group names and default group, and never guesses from project names", async () => {
  renderDispatcher("old", {
    labels: { work: "Clients", personal: "Home" },
    defaultGroup: "personal",
    categories: { work: "work" },
  });
  const home = await screen.findByRole("list", { name: "Home" });
  expect(screen.getByRole("list", { name: "Clients" })).toBeDefined();
  // "Blog" has no explicit group, so it lands in the default group.
  expect(within(home).getByRole("link", { name: /Blog/ })).toBeDefined();
  expect(within(screen.getByRole("list", { name: "Clients" })).getByRole("link", { name: /Demo/ })).toBeDefined();
});
