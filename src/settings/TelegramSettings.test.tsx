// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "../sidebar/test-slot";
import type { TelegramStatus } from "../notify/telegram-contract";
import { TelegramSettings } from "./TelegramSettings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
afterEach(cleanup);

const BASE: TelegramStatus = {
  enabled: true,
  tokenSet: true,
  chatId: "",
  quietStart: "",
  quietEnd: "",
  quietNow: false,
  quietInvalid: false,
  chatIdInvalid: false,
  ready: false,
};

function render(initial: Partial<TelegramStatus> = {}, overrides: Record<string, (input: any) => unknown> = {}) {
  let stored = { ...BASE, ...initial };
  const calls: Array<[string, unknown]> = [];
  const record = (name: string, fn: (input: any) => unknown) => (input: unknown) => {
    calls.push([name, input]);
    return fn(input);
  };
  renderSlot(
    { component: TelegramSettings },
    {},
    {
      rpc: {
        getTelegramStatus: () => stored,
        updateTelegramSettings: record("update", (input: Record<string, unknown>) => {
          const { token, clearChat, ...rest } = input;
          stored = {
            ...stored,
            ...rest,
            ...(token === undefined ? {} : { tokenSet: token !== null }),
            ...(clearChat ? { chatId: "" } : {}),
          } as TelegramStatus;
          return stored;
        }),
        telegramVerify: record("verify", () => ({
          ok: true,
          message: "Token works. Bot: @beesk_bot.",
          botUsername: "beesk_bot",
        })),
        telegramFindChats: record("find", () => ({
          ok: true,
          message: "Pick the chat to use.",
          chats: [{ id: "7", title: "Ann", type: "private" }],
        })),
        telegramUseChat: record("use", ({ chatId }: { chatId: string }) => {
          stored = { ...stored, chatId, ready: true };
          return { ok: true, message: "Chat saved." };
        }),
        telegramSendTest: record("test", () => ({ ok: true, message: "Test message sent." })),
        ...Object.fromEntries(Object.entries(overrides).map(([name, fn]) => [name, record(name, fn)])),
      } as never,
    },
  );
  return { calls, names: () => calls.map(([name]) => name) };
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });

it("while off, every control is disabled and nothing is requested", async () => {
  const { calls } = render({ enabled: false });
  await screen.findByRole("heading", { name: "Telegram" });
  for (const name of ["Verify", "Detect chat", "Send test", "Remove"]) expect(button(name).disabled).toBe(true);
  expect((screen.getByLabelText("Bot token") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("Quiet hours start") as HTMLInputElement).disabled).toBe(true);
  expect(calls).toEqual([]);
});

it("walks token, chat and test in order: Detect and Send test stay locked until each step is done", async () => {
  const { names } = render();
  await screen.findByRole("heading", { name: "Telegram" });
  expect(button("Detect chat").disabled).toBe(true);
  expect(button("Send test").disabled).toBe(true);
  expect(screen.getByText("Verify the token first.")).toBeTruthy();

  await click("Verify");
  await waitFor(() => expect(screen.getByText("Token works. Bot: @beesk_bot.")).toBeTruthy());
  expect(button("Detect chat").disabled).toBe(false);
  expect(button("Send test").disabled).toBe(true); // token verified, but no chat chosen
  expect(screen.getByText("Pick a chat first.")).toBeTruthy();

  await click("Detect chat");
  await click("Use this chat");
  await waitFor(() => expect(screen.getByText(/Sending to chat 7\./)).toBeTruthy());
  expect(button("Send test").disabled).toBe(false);

  await click("Send test");
  await waitFor(() => expect(screen.getByText("Test message sent.")).toBeTruthy());
  expect(names()).toEqual(["verify", "find", "use", "test"]);
});

it("Verify saves a pasted token first, then checks it; the token is never shown again", async () => {
  const { calls } = render({ tokenSet: false });
  await screen.findByRole("heading", { name: "Telegram" });
  expect(button("Verify").disabled).toBe(true);
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Bot token"), { target: { value: " 123:ABC " } });
  });
  await click("Verify");
  await waitFor(() => expect(screen.getByText("Token works. Bot: @beesk_bot.")).toBeTruthy());
  expect(calls.map(([name]) => name)).toEqual(["update", "verify"]);
  expect(calls[0]?.[1]).toEqual({ token: "123:ABC" });
  expect((screen.getByLabelText("Bot token") as HTMLInputElement).value).toBe("");
});

it("shows the server's failure text under the step that failed, in the error tone", async () => {
  render(
    { chatId: "42", ready: true },
    {
      telegramVerify: () => ({ ok: true, message: "Token works. Bot: @beesk_bot.", botUsername: "beesk_bot" }),
      telegramSendTest: () => ({
        ok: false,
        message:
          "Telegram blocked the message: the bot was blocked or removed. Open the chat, press Start, then try again.",
      }),
    },
  );
  await screen.findByRole("heading", { name: "Telegram" });
  await click("Verify");
  await waitFor(() => expect(button("Send test").disabled).toBe(false));
  await click("Send test");
  const note = await screen.findByText(/Telegram blocked the message/);
  expect(note.className).toContain("text-destructive");
  expect(screen.getByText("Token works. Bot: @beesk_bot.").className).not.toContain("text-destructive");
});

it("a request that throws becomes an inline message, not a crash", async () => {
  render({}, { telegramVerify: () => Promise.reject(new Error("socket closed")) });
  await screen.findByRole("heading", { name: "Telegram" });
  await click("Verify");
  const note = await screen.findByText(/socket closed|Request failed/);
  expect(note.className).toContain("text-destructive");
  expect(button("Detect chat").disabled).toBe(true); // a failed verify keeps the chat step locked
});

it("Remove forgets the token and the chat and locks the later steps again", async () => {
  const { calls } = render({ chatId: "42", ready: true });
  await screen.findByRole("heading", { name: "Telegram" });
  await click("Verify");
  await waitFor(() => expect(button("Send test").disabled).toBe(false));
  await click("Remove");
  expect(calls.at(-1)).toEqual(["update", { token: null, clearChat: true }]);
  await waitFor(() => expect(button("Send test").disabled).toBe(true));
});

it("saves quiet hours through the server on blur", async () => {
  const { calls } = render();
  const start = (await screen.findByLabelText("Quiet hours start")) as HTMLInputElement;
  await act(async () => {
    fireEvent.change(start, { target: { value: "22:00" } });
    fireEvent.blur(start);
  });
  expect(calls).toEqual([["update", { quietStart: "22:00" }]]);
});
