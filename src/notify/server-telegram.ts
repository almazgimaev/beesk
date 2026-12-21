import type { BbPluginApi, PluginRpcHandlers } from "@get-bb/plugin-sdk";
import type { Notifier } from "./server-notify";
import { createTelegramClient, TelegramError, type TelegramClient } from "./telegram-api";
import { telegramRpcContract, type TelegramStatus } from "./telegram-contract";
import { formatNotice, inQuietHours, isChatId, parseClock } from "./telegram-format";
import { createSecretStore, type SecretStore } from "../secrets/server-secrets";
import { createKvSettings, migrateLegacySettings } from "../settings/kv-settings";
import { z } from "zod";

const CHANNEL_ID = "telegram";
const KV_SETTINGS = "telegram.settings";
const KV_MIGRATED = "telegram.settings.migrated";

interface StoredTelegram {
  enabled: boolean;
  chatId: string;
  quietStart: string;
  quietEnd: string;
}

/** Whatever kv holds (nothing, or a damaged value) becomes a complete value; quiet hours that are not HH:MM are dropped. */
function readStored(raw: unknown): StoredTelegram {
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const time = (value: unknown) => (text(value) === "" || parseClock(text(value)) !== null ? text(value) : "");
  return {
    enabled: o.enabled === true,
    chatId: text(o.chatId),
    quietStart: time(o.quietStart),
    quietEnd: time(o.quietEnd),
  };
}
const clock = z.string().refine((value) => value === "" || parseClock(value) !== null, "Use HH:MM, for example 22:00");
const OFF_MESSAGE = "Telegram is off. Turn it on in Beesk settings first.";

interface TelegramOptions {
  /** Test seams: the Bot API host, the transport and the clock. */
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** True on the very first start of a new install: there are no old host settings to migrate. */
  freshInstall?: boolean;
  /** The shared secret store; a private one is created when omitted. */
  secrets?: SecretStore;
}

/**
 * Opt-in Telegram notifications. Everything is off by default: while the switch is off or the token or chat id
 * is missing, no escalation channel is registered, no request leaves the machine and the setup RPCs answer
 * "off". The bot token lives only in the server-side secret store and is never part of an RPC result, log line or
 * error message.
 */
export async function createTelegramServer(bb: BbPluginApi, notifier: Notifier, options: TelegramOptions = {}) {
  const now = options.now ?? (() => new Date());
  // The bot token lives in Beesk's own secret store; the rest is kv state edited in the Telegram card. Beesk
  // declares no host settings, so the host's Configuration block has nothing of ours.
  const secrets = options.secrets ?? createSecretStore(bb, { freshInstall: options.freshInstall });
  const stored = createKvSettings(bb, KV_SETTINGS, readStored);
  const legacy = {
    telegramEnabled: { type: "boolean", label: "Telegram notifications", default: false },
    telegramChatId: { type: "string", label: "Telegram chat id", default: "" },
    telegramQuietStart: { type: "string", label: "Quiet hours start (HH:MM)", default: "" },
    telegramQuietEnd: { type: "string", label: "Quiet hours end (HH:MM)", default: "" },
  } as const;
  // Builds before the kv store kept these four as host settings: copy them once, then forget them.
  const migrated = migrateLegacySettings(
    bb,
    KV_MIGRATED,
    legacy,
    async (old) => {
      await stored.set({
        enabled: old.telegramEnabled,
        chatId: old.telegramChatId,
        quietStart: old.telegramQuietStart,
        quietEnd: old.telegramQuietEnd,
      });
    },
    options.freshInstall,
  ).catch((error) => bb.log.warn(`Telegram settings were not migrated: ${String(error)}`));

  type Config = {
    telegramEnabled: boolean;
    telegramBotToken: string | undefined;
    telegramChatId: string;
    telegramQuietStart: string;
    telegramQuietEnd: string;
  };
  /** Settings with the pasted whitespace removed from the token and chat id. */
  const load = async (): Promise<Config> => {
    await migrated;
    const [own, token] = await Promise.all([stored.get(), secrets.get("telegramBotToken")]);
    return {
      telegramEnabled: own.enabled,
      telegramBotToken: token,
      telegramChatId: own.chatId.trim(),
      telegramQuietStart: own.quietStart,
      telegramQuietEnd: own.quietEnd,
    };
  };
  const chatOk = (config: Config) => isChatId(config.telegramChatId);
  /** Quiet hours are unusable when only one bound is set or a bound is not HH:MM. */
  const quietInvalid = (config: Config) => {
    const { telegramQuietStart: from, telegramQuietEnd: to } = config;
    if (from === "" && to === "") return false;
    return parseClock(from) === null || parseClock(to) === null;
  };
  const ready = (config: Config) => config.telegramEnabled && !!config.telegramBotToken && chatOk(config);
  const clientFor = (config: Config): TelegramClient =>
    createTelegramClient({
      token: config.telegramBotToken ?? "",
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const quiet = (config: Config) => inQuietHours(now(), config.telegramQuietStart, config.telegramQuietEnd);

  /** One aggregated message per call. False keeps the reminder for a retry. */
  async function send(notice: Parameters<Parameters<Notifier["registerChannel"]>[0]["send"]>[0]): Promise<boolean> {
    const config = await load();
    if (!ready(config) || quiet(config)) return false;
    try {
      await clientFor(config).sendMessage(config.telegramChatId, formatNotice(notice));
      return true;
    } catch (error) {
      bb.log.warn(`Telegram notification not sent: ${error instanceof TelegramError ? error.code : "failed"}`);
      return false;
    }
  }

  // The channel exists only while Telegram is switched on and set up. A registered channel that answers false
  // makes reminders retry every 15 minutes, which would be pointless noise for a user who never turned this on.
  let unregister: (() => void) | null = null;
  const sync = (config: Config) => {
    if (ready(config) && !unregister) unregister = notifier.registerChannel({ id: CHANNEL_ID, send });
    else if (!ready(config) && unregister) {
      unregister();
      unregister = null;
    }
  };
  const initial = await load();
  // Applied one after another, so a quick series of changes cannot leave the channel in a stale state.
  let chain: Promise<unknown> = Promise.resolve();
  const refresh = () => {
    const next = chain.then(() => load().then(sync));
    chain = next.catch((error) => bb.log.warn(`Telegram settings not read: ${String(error)}`));
    return chain;
  };
  secrets.onChange(() => void refresh());
  stored.onChange(() => void refresh());
  sync(initial);

  const status = (config: Config): TelegramStatus => ({
    enabled: config.telegramEnabled,
    tokenSet: !!config.telegramBotToken,
    chatId: config.telegramChatId,
    quietStart: config.telegramQuietStart,
    quietEnd: config.telegramQuietEnd,
    quietNow: quiet(config),
    quietInvalid: quietInvalid(config),
    chatIdInvalid: config.telegramChatId !== "" && !chatOk(config),
    ready: ready(config),
  });

  /** Run one setup step. Explicit user clicks only; answers "off" without any request while Telegram is off. */
  async function step<T extends { ok: boolean; message: string }>(
    run: (client: TelegramClient, config: Config) => Promise<T>,
    needs: { chat?: boolean } = {},
  ): Promise<T | { ok: false; message: string; disabled?: true }> {
    const config = await load();
    if (!config.telegramEnabled) return { ok: false, message: OFF_MESSAGE, disabled: true };
    if (!config.telegramBotToken) return { ok: false, message: "Add the bot token first." };
    if (needs.chat && !config.telegramChatId) return { ok: false, message: "Pick a chat first." };
    try {
      return await run(clientFor(config), config);
    } catch (error) {
      return { ok: false, message: error instanceof TelegramError ? error.message : "Telegram request failed." };
    }
  }

  const handlers: PluginRpcHandlers<typeof telegramRpcContract> = {
    getTelegramStatus: async () => status(await load()),

    updateTelegramSettings: async (input) => {
      await migrated;
      if (input.token !== undefined) await secrets.set("telegramBotToken", input.token);
      await stored.set({
        ...(input.enabled !== undefined && { enabled: input.enabled }),
        ...(input.clearChat && { chatId: "" }),
        ...(input.quietStart !== undefined && { quietStart: input.quietStart }),
        ...(input.quietEnd !== undefined && { quietEnd: input.quietEnd }),
      });
      await refresh();
      return status(await load());
    },

    telegramVerify: (_input) =>
      step(async (client) => {
        const bot = await client.getMe();
        return { ok: true, message: `Token works. Bot: @${bot.username}.`, botUsername: bot.username };
      }),

    telegramFindChats: async (_input) => {
      const result = await step(async (client) => {
        const chats = await client.discoverChats();
        return {
          ok: true,
          chats,
          message: chats.length
            ? "Pick the chat to use."
            : "No chats yet. Send any message to your bot in Telegram, then detect the chat again.",
        };
      });
      return "chats" in result ? result : { ...result, chats: [] };
    },

    telegramUseChat: async ({ chatId }) => {
      if (!(await load()).telegramEnabled) return { ok: false, message: OFF_MESSAGE, disabled: true };
      if (!isChatId(chatId))
        return {
          ok: false,
          message: "A chat id is a number such as 123456789 or -1001234567890, or an @channel name.",
        };
      await stored.set({ chatId });
      await refresh();
      return { ok: true, message: "Chat saved." };
    },

    telegramSendTest: (_input) =>
      step(
        async (client, config) => {
          await client.sendMessage(
            config.telegramChatId,
            formatNotice({ title: "Beesk test", body: "Telegram notifications are working." }),
          );
          return {
            ok: true,
            message: quiet(config)
              ? "Test message sent. Quiet hours are on right now, so real reminders would wait."
              : "Test message sent.",
          };
        },
        { chat: true },
      ),
  };

  return { contract: telegramRpcContract, handlers };
}
