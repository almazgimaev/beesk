import { afterEach, describe, expect, it, vi } from "vitest";
import { seedSecrets } from "../secrets/test-secrets";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createNotifier } from "./server-notify";
import { createTelegramClient, TelegramError } from "./telegram-api";
import { escapeHtml, formatNotice, inQuietHours, isChatId, parseClock, TELEGRAM_TEXT_LIMIT } from "./telegram-format";
import { createTelegramServer } from "./server-telegram";

const TOKEN = "123456:SECRET-token-value";
const BASE = "http://telegram.test";
const NOTICE = { kind: "reminder" as const, title: "Still waiting <you>", body: "2 threads blocked & 1 failed." };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ok = (result: unknown = true) => json({ ok: true, result });
const fail = (status: number, description = "x") => json({ ok: false, error_code: status, description }, status);

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(open.splice(0).map((dispose) => dispose()));
});

async function setup(
  settings: Record<string, string | boolean> = {},
  respond: (url: string, body: Record<string, unknown>) => Response | Promise<Response> = () => ok(),
  now = () => new Date(2026, 0, 1, 12, 0),
  migrate = false,
) {
  const calls: Array<{ url: string; body: Record<string, any> }> = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body });
    return respond(String(url), body);
  });
  // The token is in the secret store and the rest is kv state, as the card writes them. `migrate: true` leaves the
  // old host-setting keys in place for the one-time migration instead.
  const { telegramBotToken, ...plain } = settings;
  const { bb, harness } = createFakePluginHost({ pluginId: "beesk", settings: migrate ? settings : {} });
  if (!migrate) {
    await seedSecrets(bb, telegramBotToken === undefined ? {} : { telegramBotToken: String(telegramBotToken) });
    await bb.storage.kv.set("telegram.settings", {
      enabled: plain.telegramEnabled === true,
      chatId: plain.telegramChatId ?? "",
      quietStart: plain.telegramQuietStart ?? "",
      quietEnd: plain.telegramQuietEnd ?? "",
    });
    await bb.storage.kv.set("telegram.settings.migrated", true);
  }
  const notifier = createNotifier(bb, () => false);
  const telegram = await createTelegramServer(bb, notifier, { baseUrl: BASE, fetch: fetchMock as never, now });
  bb.rpc.register(telegram.contract, telegram.handlers as never);
  open.push(() => harness.lifecycle.dispose());
  const rpc = (method: string, input: unknown = {}) => harness.callRpc(method, input) as Promise<any>;
  const logs = () => harness.inspection.logEntries.map((entry) => entry.message).join("\n");
  return { bb, harness, notifier, fetchMock, calls, rpc, logs };
}

const READY = { telegramEnabled: true, telegramBotToken: TOKEN, telegramChatId: "42" };

describe("off means off", () => {
  it("makes no request and registers no channel with default settings", async () => {
    const f = await setup();
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
    for (const method of ["telegramVerify", "telegramFindChats", "telegramSendTest"]) {
      expect(await f.rpc(method)).toMatchObject({ ok: false, disabled: true });
    }
    expect(await f.rpc("telegramUseChat", { chatId: "42" })).toMatchObject({ ok: false, disabled: true });
    expect(await f.rpc("getTelegramStatus")).toMatchObject({ enabled: false, tokenSet: false, ready: false });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("makes no request when the token is set but the switch is off", async () => {
    const f = await setup({ telegramBotToken: TOKEN, telegramChatId: "42" });
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
    expect(await f.rpc("telegramVerify")).toMatchObject({ disabled: true });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("makes no request when on but the token or chat id is missing", async () => {
    for (const settings of [
      { telegramEnabled: true } as Record<string, string | boolean>,
      { telegramEnabled: true, telegramBotToken: TOKEN },
    ]) {
      const f = await setup(settings);
      expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
      expect(await f.rpc("telegramSendTest")).toMatchObject({ ok: false });
      expect(f.fetchMock).not.toHaveBeenCalled();
    }
    const noToken = await setup({ telegramEnabled: true });
    expect(await noToken.rpc("telegramVerify")).toMatchObject({ ok: false, message: expect.stringContaining("token") });
    expect(noToken.fetchMock).not.toHaveBeenCalled();
  });

  it("follows the settings live without a reload", async () => {
    const f = await setup();
    await f.rpc("updateTelegramSettings", { token: TOKEN });
    await f.rpc("updateTelegramSettings", { enabled: true });
    await f.rpc("telegramUseChat", { chatId: "42" });
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: true });
    expect(f.calls).toHaveLength(1);
    await f.rpc("updateTelegramSettings", { enabled: false });
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
    expect(f.calls).toHaveLength(1);
  });
});

describe("delivery", () => {
  it("sends one escaped HTML message per notice, never the token in the body", async () => {
    const f = await setup(READY);
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: true });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.url).toBe(`${BASE}/bot${TOKEN}/sendMessage`);
    expect(f.calls[0]?.body).toEqual({
      chat_id: "42",
      text: "<b>Still waiting &lt;you&gt;</b>\n2 threads blocked &amp; 1 failed.",
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  });

  it("returns false inside quiet hours that wrap midnight, and sends outside them", async () => {
    const at =
      (h: number, m = 0) =>
      () =>
        new Date(2026, 0, 1, h, m);
    const quiet = { ...READY, telegramQuietStart: "22:00", telegramQuietEnd: "07:00" };
    for (const [hour, minute] of [
      [23, 30],
      [3, 0],
      [22, 0],
      [6, 59],
    ] as const) {
      const f = await setup(quiet, () => ok(), at(hour, minute));
      expect(await f.notifier.remind(NOTICE)).toEqual({ retry: true, escalated: false });
      expect(f.fetchMock).not.toHaveBeenCalled();
    }
    for (const [hour, minute] of [
      [7, 0],
      [12, 0],
      [21, 59],
    ] as const) {
      const f = await setup(quiet, () => ok(), at(hour, minute));
      expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: true });
    }
  });

  it.each([
    ["401", () => fail(401, "Unauthorized")],
    ["403", () => fail(403, "Forbidden: bot was blocked by the user")],
    ["429", () => fail(429, "Too Many Requests: retry after 5")],
    ["network error", () => Promise.reject(new Error(`getaddrinfo failed for /bot${TOKEN}/sendMessage`))],
    ["not json", () => new Response("<html>", { status: 502 })],
  ])("returns false on %s and leaks no secret", async (_name, respond) => {
    const f = await setup(READY, respond as never);
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: true, escalated: false });
    expect(f.logs()).not.toContain(TOKEN);
    expect(f.logs()).toContain("Telegram notification not sent");
  });
});

describe("setup helper", () => {
  it("verifies the token with getMe and never echoes it", async () => {
    const f = await setup({ telegramEnabled: true, telegramBotToken: TOKEN }, () =>
      ok({ id: 1, is_bot: true, first_name: "Beesk Bot", username: "beesk_bot" }),
    );
    const result = await f.rpc("telegramVerify");
    expect(result).toMatchObject({ ok: true, botUsername: "beesk_bot" });
    expect(f.calls[0]?.url).toBe(`${BASE}/bot${TOKEN}/getMe`);
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(await f.rpc("getTelegramStatus"))).not.toContain(TOKEN);
    expect(await f.rpc("getTelegramStatus")).toMatchObject({ enabled: true, tokenSet: true, ready: false });
  });

  it("maps a bad token to a friendly message", async () => {
    const f = await setup({ telegramEnabled: true, telegramBotToken: TOKEN }, () => fail(401, "Unauthorized"));
    const result = await f.rpc("telegramVerify");
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("rejected the bot token") });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("discovers chats from getUpdates, deduplicated, newest first, then saves the chosen one", async () => {
    const f = await setup({ telegramEnabled: true, telegramBotToken: TOKEN }, () =>
      ok([
        { update_id: 1, message: { chat: { id: 7, type: "private", first_name: "Ann", last_name: "Lee" } } },
        { update_id: 2, channel_post: { chat: { id: -100123, type: "channel", title: "Alerts" } } },
        { update_id: 3, message: { chat: { id: 7, type: "private", first_name: "Ann" } } },
      ]),
    );
    const found = await f.rpc("telegramFindChats");
    expect(found.chats).toEqual([
      { id: "7", title: "Ann", type: "private" },
      { id: "-100123", title: "Alerts", type: "channel" },
    ]);
    expect(f.calls[0]?.url).toBe(`${BASE}/bot${TOKEN}/getUpdates`);
    expect(await f.rpc("telegramUseChat", { chatId: "-100123" })).toMatchObject({ ok: true });
    expect(await f.rpc("getTelegramStatus")).toMatchObject({ chatId: "-100123", ready: true });
    expect(await f.rpc("telegramUseChat", { chatId: "not a chat" })).toMatchObject({ ok: false });
  });

  it("explains an empty result and a webhook conflict", async () => {
    const empty = await setup({ telegramEnabled: true, telegramBotToken: TOKEN }, () => ok([]));
    expect(await empty.rpc("telegramFindChats")).toMatchObject({
      ok: true,
      chats: [],
      message: expect.stringContaining("Send any message"),
    });
    const hook = await setup({ telegramEnabled: true, telegramBotToken: TOKEN }, () => fail(409, "Conflict: webhook"));
    expect(await hook.rpc("telegramFindChats")).toMatchObject({
      ok: false,
      chats: [],
      message: expect.stringContaining("webhook"),
    });
  });

  it("sends a test message even inside quiet hours and says so", async () => {
    const f = await setup({ ...READY, telegramQuietStart: "11:00", telegramQuietEnd: "13:00" }, () => ok());
    expect(await f.rpc("telegramSendTest")).toMatchObject({
      ok: true,
      message: expect.stringContaining("Quiet hours"),
    });
    expect(f.calls[0]?.body).toMatchObject({ chat_id: "42", parse_mode: "HTML" });
  });

  it("rejects invalid quiet hours at the settings boundary", async () => {
    const f = await setup();
    await expect(f.rpc("updateTelegramSettings", { quietStart: "25:99" })).rejects.toThrow();
  });
});

describe("settings card", () => {
  it("saves the switch, token and quiet hours; the token goes only to the secret setting and never comes back", async () => {
    const f = await setup();
    const status = await f.rpc("updateTelegramSettings", {
      enabled: true,
      token: ` ${TOKEN} `,
      quietStart: "22:00",
      quietEnd: "07:00",
    });
    expect(status).toMatchObject({ enabled: true, tokenSet: true, quietStart: "22:00", quietEnd: "07:00" });
    expect(JSON.stringify(status)).not.toContain(TOKEN);
    expect(await f.rpc("updateTelegramSettings", { token: null, clearChat: true })).toMatchObject({
      tokenSet: false,
      chatId: "",
    });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("rejects bad quiet hours and unknown fields at the RPC boundary", async () => {
    const f = await setup();
    await expect(f.rpc("updateTelegramSettings", { quietStart: "25:99" })).rejects.toThrow();
    await expect(f.rpc("updateTelegramSettings", { chatId: "1" })).rejects.toThrow();
  });

  it("answers 'Pick a chat first.' to a test with no chat, without any request", async () => {
    const f = await setup({ telegramEnabled: true, telegramBotToken: TOKEN });
    expect(await f.rpc("telegramSendTest")).toEqual({ ok: false, message: "Pick a chat first." });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("tells a blocked bot, an unknown chat and a network failure apart", async () => {
    const blocked = await setup(READY, () => fail(403, "Forbidden: bot was blocked by the user"));
    expect(await blocked.rpc("telegramSendTest")).toMatchObject({
      ok: false,
      message: expect.stringContaining("blocked or removed"),
    });
    const missing = await setup(READY, () => fail(400, "Bad Request: chat not found"));
    expect(await missing.rpc("telegramSendTest")).toMatchObject({
      ok: false,
      message: expect.stringContaining("cannot find this chat"),
    });
    const badId = await setup(READY, () => fail(400, "Bad Request: wrong chat id"));
    expect(await badId.rpc("telegramSendTest")).toMatchObject({
      ok: false,
      message: expect.stringContaining("Check the chat id"),
    });
    const down = await setup(READY, () => Promise.reject(new Error(`fetch failed ${TOKEN}`)));
    const result = await down.rpc("telegramSendTest");
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining("Could not reach Telegram") });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});

describe("settings storage", () => {
  const LEGACY = {
    telegramEnabled: true,
    telegramBotToken: TOKEN,
    telegramChatId: "42",
    telegramQuietStart: "22:00",
    telegramQuietEnd: "07:00",
  };

  it("copies the old host settings into kv once, moves the token to the secret store, and forgets the old fields", async () => {
    const f = await setup(LEGACY, () => ok(), undefined, true);
    expect(await f.rpc("getTelegramStatus")).toMatchObject({
      enabled: true,
      tokenSet: true,
      chatId: "42",
      quietStart: "22:00",
      quietEnd: "07:00",
      ready: true,
    });
    expect(await f.bb.storage.kv.get("telegram.settings")).toEqual({
      enabled: true,
      chatId: "42",
      quietStart: "22:00",
      quietEnd: "07:00",
    });
    expect(JSON.stringify(await f.bb.storage.kv.get("telegram.settings"))).not.toContain(TOKEN);
    expect(await f.bb.storage.kv.get("telegram.settings.migrated")).toBe(true);
    // The token moved to the secret store and the host setting was unset.
    expect(await f.bb.storage.kv.get("secrets.migrated")).toBe(true);
    // The migrated channel is live: a reminder escalates.
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: true });
  });

  it("starts from the defaults with no old values, and repairs a damaged stored value", async () => {
    const fresh = await setup({}, () => ok(), undefined, true);
    expect(await fresh.rpc("getTelegramStatus")).toMatchObject({ enabled: false, tokenSet: false, chatId: "" });
    const damaged = await setup();
    await damaged.bb.storage.kv.set("telegram.settings", { enabled: "yes", quietStart: "99:99", chatId: 5 } as never);
    expect(await damaged.rpc("getTelegramStatus")).toMatchObject({ enabled: false, chatId: "", quietStart: "" });
  });

  it("declares no host setting, so the host's Configuration block has nothing of Beesk's", async () => {
    const f = await setup();
    expect(f.harness.inspection.registrations.settingsDescriptors).toEqual({});
  });

  it("keeps the token out of every RPC result, kv value and log, and removes it on request", async () => {
    const f = await setup({ telegramEnabled: true });
    const saved = await f.rpc("updateTelegramSettings", { token: TOKEN });
    expect(saved.tokenSet).toBe(true);
    const seen = [saved, await f.rpc("getTelegramStatus"), await f.bb.storage.kv.get("telegram.settings"), f.logs()];
    expect(JSON.stringify(seen)).not.toContain(TOKEN);
    expect((await f.rpc("updateTelegramSettings", { token: null })).tokenSet).toBe(false);
  });
});

describe("review fixes", () => {
  it("setup RPCs make zero fetches while the switch is off, even with token and chat", async () => {
    const f = await setup({ telegramBotToken: TOKEN, telegramChatId: "42" });
    for (const method of ["telegramVerify", "telegramFindChats", "telegramSendTest", "getTelegramStatus"])
      await f.rpc(method);
    await f.rpc("telegramUseChat", { chatId: "43" });
    expect(f.fetchMock).not.toHaveBeenCalled();
  });

  it("registers once across repeated changes and unregisters when switched off", async () => {
    const f = await setup(READY);
    await f.rpc("telegramUseChat", { chatId: "43" });
    await f.rpc("updateTelegramSettings", { quietStart: "01:00", quietEnd: "02:00" });
    await f.notifier.remind(NOTICE);
    expect(f.calls).toHaveLength(1);
    await f.rpc("updateTelegramSettings", { enabled: false });
    await f.rpc("updateTelegramSettings", { enabled: true });
    await f.notifier.remind(NOTICE);
    expect(f.calls).toHaveLength(2);
    await f.rpc("updateTelegramSettings", { enabled: false });
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
    expect(f.calls).toHaveLength(2);
  });

  it("keeps the token out of every RPC result and out of the warning after a failure", async () => {
    const f = await setup(READY, () => fail(401));
    const results = [
      await f.rpc("getTelegramStatus"),
      await f.rpc("telegramVerify"),
      await f.rpc("telegramFindChats"),
      await f.rpc("telegramSendTest"),
    ];
    await f.notifier.remind(NOTICE);
    expect(JSON.stringify(results)).not.toContain(TOKEN);
    expect(f.logs()).toContain("Telegram notification not sent: invalid_token");
    expect(f.logs()).not.toContain(TOKEN);
  });

  it("trims the token and chat id, and treats an invalid chat id as not ready", async () => {
    const f = await setup({ ...READY, telegramBotToken: `  ${TOKEN}\n`, telegramChatId: " 42 " });
    await f.notifier.remind(NOTICE);
    expect(f.calls[0]?.url).toBe(`${BASE}/bot${TOKEN}/sendMessage`);
    expect(f.calls[0]?.body.chat_id).toBe("42");
    const bad = await setup({ ...READY, telegramChatId: "not a chat" });
    expect(await bad.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: false });
    expect(await bad.rpc("getTelegramStatus")).toMatchObject({ ready: false, chatIdInvalid: true });
    expect(bad.fetchMock).not.toHaveBeenCalled();
  });

  it("flags half-set quiet hours and ignores them", async () => {
    const f = await setup(
      { ...READY, telegramQuietStart: "00:00" },
      () => ok(),
      () => new Date(2026, 0, 1, 5, 0),
    );
    expect(await f.rpc("getTelegramStatus")).toMatchObject({ quietInvalid: true, quietNow: false });
    expect(await f.notifier.remind(NOTICE)).toEqual({ retry: false, escalated: true });
  });

  it("escapes injected markup and cuts a title at 300 characters ending in '&' without a broken entity", () => {
    const text = formatNotice({ title: `${"a".repeat(299)}&`, body: '<a href="x">hi</a> & <script>' });
    expect(text).not.toMatch(/<a |<script/);
    const title = text.slice(3, text.indexOf("</b>"));
    expect(title).not.toMatch(/&(?!amp;|lt;|gt;)/);
    expect(title.length).toBeLessThanOrEqual(300);
    expect(text).toContain('&lt;a href="x"&gt;hi&lt;/a&gt; &amp; &lt;script&gt;');
  });

  it("times out on a stalled body, even when the transport ignores the signal", async () => {
    const stalled = (async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })) as never;
    const client = createTelegramClient({ token: TOKEN, baseUrl: BASE, fetch: stalled, timeoutMs: 20 });
    await expect(client.getMe()).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("client", () => {
  it("times out after the limit with a friendly error and no token", async () => {
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error(`aborted ${TOKEN}`)));
      })) as never;
    const client = createTelegramClient({ token: TOKEN, baseUrl: BASE, fetch: hang, timeoutMs: 20 });
    const error = await client.getMe().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TelegramError);
    expect(error).toMatchObject({ code: "timeout" });
    expect(String((error as Error).message)).not.toContain(TOKEN);
  });

  it("uses an 8 second timeout by default", async () => {
    vi.useFakeTimers();
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("x"))),
      )) as never;
    const pending = createTelegramClient({ token: TOKEN, baseUrl: BASE, fetch: hang })
      .getMe()
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(7999);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ code: "timeout" });
  });
});

describe("format and quiet hours", () => {
  it("escapes the three HTML characters", () => {
    expect(escapeHtml("a<b>&c")).toBe("a&lt;b&gt;&amp;c");
  });

  it("stays valid and under the limit for a huge notice, never splitting an entity", () => {
    const text = formatNotice({ title: "T", body: "&".repeat(10_000) });
    expect(text.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(text.endsWith("…")).toBe(true);
    expect(text.replace(/&amp;/g, "").replace("<b>T</b>\n", "").replace("…", "")).toBe("");
    expect(formatNotice({ title: "Only title", body: "  " })).toBe("<b>Only title</b>");
  });

  it("parses HH:MM strictly", () => {
    expect(parseClock("07:05")).toBe(425);
    for (const bad of ["", "7:05", "24:00", "12:60", "noon"]) expect(parseClock(bad)).toBeNull();
  });

  it("treats empty, invalid or equal bounds as no quiet hours", () => {
    const noon = new Date(2026, 0, 1, 12, 0);
    expect(inQuietHours(noon, "", "")).toBe(false);
    expect(inQuietHours(noon, "12:00", "12:00")).toBe(false);
    expect(inQuietHours(noon, "bad", "13:00")).toBe(false);
    expect(inQuietHours(noon, "11:00", "13:00")).toBe(true);
    expect(inQuietHours(noon, "13:00", "11:00")).toBe(false);
    expect(inQuietHours(new Date(2026, 0, 1, 13, 30), "13:00", "11:00")).toBe(true);
  });

  it("validates chat ids", () => {
    for (const good of ["42", "-1001234567890", "@alerts_channel"]) expect(isChatId(good)).toBe(true);
    for (const bad of ["", "abc", "@x", "1 2", "https://t.me/x"]) expect(isChatId(bad)).toBe(false);
  });
});
