// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "../sidebar/test-slot";
import { NoticeOverlay } from "./NoticeOverlay";
import { NOTICE_CHANNEL } from "./notice";

const message = vi.fn();
const error = vi.fn();
vi.mock("../sidebar/lib/toast", () => ({
  toast: {
    message: (...args: unknown[]) => message(...args),
    error: (...args: unknown[]) => error(...args),
  },
  errorDetail: () => undefined,
}));

afterEach(() => {
  cleanup();
  message.mockReset();
  error.mockReset();
});

const render = (choice = vi.fn(async () => ({ enabled: true, message: "Transfer requested." }))) => ({
  choice,
  rendered: renderSlot({ component: NoticeOverlay }, {}, { rpc: { dispatcherChoice: choice } }),
});

it("turns a notice into a popup and ignores malformed payloads", async () => {
  const { rendered } = render();
  await rendered.behavior.emitRealtime(NOTICE_CHANNEL, { nonsense: true });
  expect(message).not.toHaveBeenCalled();
  await rendered.behavior.emitRealtime(NOTICE_CHANNEL, {
    id: "n1",
    kind: "reminder",
    title: "Still waiting for you",
    body: "1 thread needs your answer.",
  });
  expect(message).toHaveBeenCalledWith(
    "Still waiting for you",
    expect.objectContaining({ id: "n1", description: "1 thread needs your answer." }),
  );
  await rendered.behavior.emitRealtime(NOTICE_CHANNEL, {
    id: "n2",
    kind: "error",
    title: "Dispatcher error",
    body: "boom",
  });
  expect(error).toHaveBeenCalledWith("Dispatcher error", expect.objectContaining({ id: "n2" }));
});

it("a transfer offer carries Transfer and Later buttons that answer through the RPC", async () => {
  const { rendered, choice } = render();
  await rendered.behavior.emitRealtime(NOTICE_CHANNEL, {
    id: "offer",
    kind: "offer",
    title: "Dispatcher context is large",
    body: "Move the work to a fresh chat?",
    offerFor: "thr_d",
  });
  const options = message.mock.calls[0]?.[1] as {
    action: { label: string; onClick: () => void };
    cancel: { label: string; onClick: () => void };
  };
  expect([options.action.label, options.cancel.label]).toEqual(["Transfer", "Later"]);
  options.action.onClick();
  options.cancel.onClick();
  await vi.waitFor(() => expect(choice).toHaveBeenCalledTimes(2));
  expect(choice).toHaveBeenNthCalledWith(1, { thread: "thr_d", action: "transfer" });
  expect(choice).toHaveBeenNthCalledWith(2, { thread: "thr_d", action: "later" });
});
