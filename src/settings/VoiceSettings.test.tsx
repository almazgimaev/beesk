// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "../sidebar/test-slot";
import type { VoiceSettingsState } from "../voice/contract";
import { VoiceSettings } from "./VoiceSettings";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
afterEach(cleanup);

const OFF: VoiceSettingsState = {
  enabled: false,
  hasApiKey: false,
  model: "gpt-realtime-2.1",
  voice: "marin",
  language: "en",
  leadPrefix: "Voice",
  maxCallMinutes: 30,
  idleHangupMinutes: 5,
};

function render(initial: Partial<VoiceSettingsState> = {}) {
  let stored = { ...OFF, ...initial };
  const writes: Array<Record<string, unknown>> = [];
  const verifies: string[] = [];
  const rendered = renderSlot(
    { component: VoiceSettings },
    {},
    {
      rpc: {
        getVoiceSettings: () => stored,
        voiceVerifyKey: () => {
          verifies.push("verify");
          return { ok: true, message: "Key works." };
        },
        updateVoiceSettings: (input: Record<string, unknown>) => {
          writes.push(input);
          const { apiKey, ...rest } = input as { apiKey?: string | null } & Partial<VoiceSettingsState>;
          stored = { ...stored, ...rest, ...(apiKey === undefined ? {} : { hasApiKey: apiKey !== null }) };
          return stored;
        },
      } as never,
    },
  );
  return { rendered, writes, verifies };
}

const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

it("shows voice as off with English defaults, every control disabled, and loads nothing secret", async () => {
  render();
  await screen.findByRole("heading", { name: "Voice" });
  expect(screen.getByRole("switch", { name: "Enable voice" }).getAttribute("aria-checked")).toBe("false");
  expect((screen.getByLabelText("Transcription language") as HTMLInputElement).value).toBe("en");
  const key = screen.getByLabelText("OpenAI API key") as HTMLInputElement;
  expect(key.type).toBe("password");
  for (const control of [key, screen.getByLabelText("Realtime model"), screen.getByLabelText("Idle hang-up")]) {
    expect((control as HTMLInputElement).disabled).toBe(true);
  }
  expect((screen.getByRole("button", { name: "Verify" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/Off\. No microphone, no network/)).toBeTruthy();
});

it("turns voice on, then Verify saves the pasted key and checks it, with the result inline", async () => {
  const { writes, verifies } = render();
  const toggle = await screen.findByRole("switch", { name: "Enable voice" });
  await act(async () => {
    fireEvent.click(toggle);
  });
  expect(screen.getByText(/On, but there is no API key yet/)).toBeTruthy();
  const verify = screen.getByRole("button", { name: "Verify" }) as HTMLButtonElement;
  expect(verify.disabled).toBe(true); // nothing to verify yet
  await act(async () => {
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: " sk-abc " } });
  });
  expect(verify.disabled).toBe(false);
  await click("Verify");
  expect(writes).toEqual([{ enabled: true }, { apiKey: "sk-abc" }]);
  expect(verifies).toEqual(["verify"]);
  await waitFor(() => expect(screen.getByText("Key works.")).toBeTruthy());
  expect(screen.getByText(/A key is stored on this machine/)).toBeTruthy();
  expect(screen.getByText(/^Ready\./)).toBeTruthy();
  expect((screen.getByLabelText("OpenAI API key") as HTMLInputElement).value).toBe("");
  await click("Remove");
  expect(writes.at(-1)).toEqual({ apiKey: null });
});

it("leaving the key field saves nothing: only Verify sends it", async () => {
  const { writes } = render({ enabled: true });
  const key = (await screen.findByLabelText("OpenAI API key")) as HTMLInputElement;
  await act(async () => {
    fireEvent.change(key, { target: { value: "sk-abc" } });
    fireEvent.blur(key);
  });
  expect(writes).toEqual([]);
});

it("saves call options through the server while on", async () => {
  const { writes } = render({ enabled: true, hasApiKey: true });
  const language = (await screen.findByLabelText("Transcription language")) as HTMLInputElement;
  await act(async () => {
    fireEvent.change(language, { target: { value: "de" } });
    fireEvent.blur(language);
  });
  expect(writes).toEqual([{ language: "de" }]);
});
