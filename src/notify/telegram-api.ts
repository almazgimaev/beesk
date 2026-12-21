// A small Telegram Bot API client, written from the public Bot API documentation (https://core.telegram.org/bots/api).
// It never returns, logs or throws the bot token: the token only appears in the request URL, and every failure is
// mapped to a fixed, friendly message that does not quote the transport error.

const TELEGRAM_BASE_URL = "https://api.telegram.org";
const TELEGRAM_TIMEOUT_MS = 8000;

type TelegramFailureCode =
  | "invalid_token"
  | "forbidden"
  | "chat_not_found"
  | "bad_request"
  | "rate_limited"
  | "webhook_active"
  | "timeout"
  | "network"
  | "unexpected";

const MESSAGES: Record<TelegramFailureCode, string> = {
  invalid_token: "Telegram rejected the bot token. Copy it again from @BotFather.",
  forbidden:
    "Telegram blocked the message: the bot was blocked or removed. Open the chat, press Start, then try again.",
  chat_not_found: "Telegram cannot find this chat. Send your bot a message, then detect the chat again.",
  bad_request: "Telegram refused the request. Check the chat id.",
  rate_limited: "Telegram is rate limiting this bot. Try again in a minute.",
  webhook_active:
    "A webhook is set or another app is reading this bot's updates, so chats cannot be discovered. Enter the chat id by hand.",
  timeout: "Telegram did not answer within 8 seconds. Check the connection and try again.",
  network: "Could not reach Telegram. Check the connection and try again.",
  unexpected: "Telegram sent an unexpected answer. Try again later.",
};

export class TelegramError extends Error {
  readonly code: TelegramFailureCode;
  constructor(code: TelegramFailureCode) {
    super(MESSAGES[code]);
    this.name = "TelegramError";
    this.code = code;
  }
}

interface TelegramChat {
  /** Numeric chat id as a string: group and channel ids are negative and can exceed 2^53 in no real case, but strings are safest. */
  id: string;
  title: string;
  type: string;
}

interface TelegramBot {
  username: string;
  name: string;
}

interface TelegramClientOptions {
  token: string;
  /** Test seam. Defaults to the public Bot API host. */
  baseUrl?: string;
  /** Test seam. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface ApiEnvelope {
  ok?: unknown;
  result?: unknown;
  error_code?: unknown;
  description?: unknown;
}

function classify(status: number, body: ApiEnvelope | null): TelegramFailureCode {
  const code = typeof body?.error_code === "number" ? body.error_code : status;
  const description = typeof body?.description === "string" ? body.description.toLowerCase() : "";
  if (code === 401 || code === 404) return "invalid_token";
  if (code === 403) return "forbidden";
  if (code === 429) return "rate_limited";
  if (code === 409) return "webhook_active";
  if (code === 400) return description.includes("chat not found") ? "chat_not_found" : "bad_request";
  return "unexpected";
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function chatFrom(value: unknown): TelegramChat | null {
  if (!isRecord(value) || (typeof value.id !== "number" && typeof value.id !== "string")) return null;
  const parts = [
    value.title,
    [value.first_name, value.last_name].filter((p) => typeof p === "string").join(" "),
    value.username,
  ];
  const title = parts.find((part): part is string => typeof part === "string" && part.trim() !== "") ?? "Chat";
  return { id: String(value.id), title, type: typeof value.type === "string" ? value.type : "unknown" };
}

export function createTelegramClient(options: TelegramClientOptions) {
  const base = (options.baseUrl ?? TELEGRAM_BASE_URL).replace(/\/+$/, "");
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? TELEGRAM_TIMEOUT_MS;

  async function call(method: string, payload: Record<string, unknown> = {}): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    // The timer covers the whole exchange, body included: a server that answers headers and then stalls must
    // not hold the caller. `bounded` rejects on abort even when the transport ignores the signal.
    const bounded = <T>(work: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        work.then(resolve, reject);
      });
    let response: Response;
    let body: ApiEnvelope | null = null;
    try {
      response = await bounded(
        doFetch(`${base}/bot${options.token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }),
      );
      try {
        const parsed: unknown = await bounded(response.json());
        body = isRecord(parsed) ? parsed : null;
      } catch {
        if (controller.signal.aborted) throw new Error("aborted");
        body = null;
      }
    } catch {
      // The transport error is dropped on purpose: some runtimes quote the request URL, which holds the token.
      throw new TelegramError(controller.signal.aborted ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok || body?.ok !== true) throw new TelegramError(classify(response.status, body));
    return body.result;
  }

  return {
    /** Validates the token and names the bot. */
    async getMe(): Promise<TelegramBot> {
      const result = await call("getMe");
      if (!isRecord(result) || typeof result.username !== "string") throw new TelegramError("unexpected");
      return {
        username: result.username,
        name: typeof result.first_name === "string" ? result.first_name : result.username,
      };
    },

    /** Chats that recently wrote to the bot (newest first, one entry per chat). Does not consume updates. */
    async discoverChats(): Promise<TelegramChat[]> {
      const result = await call("getUpdates", {
        limit: 100,
        timeout: 0,
        allowed_updates: ["message", "channel_post", "my_chat_member"],
      });
      if (!Array.isArray(result)) throw new TelegramError("unexpected");
      const seen = new Map<string, TelegramChat>();
      for (const update of [...result].reverse()) {
        if (!isRecord(update)) continue;
        for (const key of ["message", "channel_post", "my_chat_member"]) {
          const holder = update[key];
          const chat = isRecord(holder) ? chatFrom(holder.chat) : null;
          if (chat && !seen.has(chat.id)) seen.set(chat.id, chat);
        }
      }
      return [...seen.values()];
    },

    async sendMessage(chatId: string, html: string): Promise<void> {
      await call("sendMessage", {
        chat_id: chatId,
        text: html,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
    },
  };
}

export type TelegramClient = ReturnType<typeof createTelegramClient>;
