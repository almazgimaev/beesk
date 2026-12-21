import { useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useState } from "react";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { SettingRow, SettingsGroup, SwitchRow, secondaryButtonClass } from "../sidebar/settings-ui";
import type { TelegramStatus, TelegramUpdate, telegramRpcContract } from "../notify/telegram-contract";
import { Field, ResultNote, SecretInput } from "./CardField";

interface Chat {
  id: string;
  title: string;
  type: string;
}
type Result = { ok: boolean; message: string } | null;

/**
 * One guided card for the opt-in Telegram channel, top to bottom: switch, bot token with Verify, chat, test,
 * quiet hours. The token goes to the server's secret setting and is never read back. Nothing is sent while the
 * switch is off, and every request is an explicit button press.
 */
export function TelegramSettings() {
  const rpc = useRpc<typeof telegramRpcContract>();
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  const [tokenDraft, setTokenDraft] = useState("");
  /** The bot the token was verified as; reset whenever the token changes or is removed. */
  const [bot, setBot] = useState<string | null>(null);
  const [tokenResult, setTokenResult] = useState<Result>(null);
  const [chatResult, setChatResult] = useState<Result>(null);
  const [testResult, setTestResult] = useState<Result>(null);
  const [chats, setChats] = useState<Chat[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    rpc.call("getTelegramStatus", {}).then(setStatus, (error) => {
      toast.error("Could not load Telegram settings", { description: errorDetail(error) });
    });
  }, [rpc]);

  const save = useCallback(
    async (input: TelegramUpdate) => {
      try {
        const next = await rpc.call("updateTelegramSettings", input);
        setStatus(next);
        return true;
      } catch (error) {
        toast.error("Could not save Telegram settings", { description: errorDetail(error) });
        return false;
      }
    },
    [rpc],
  );

  /** Run one explicit step: the busy flag blocks double presses, a failed request becomes a message. */
  const step = async (
    set: (result: Result) => void,
    action: () => Promise<{ ok: boolean; message: string }>,
  ): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await action();
      set(result);
      return result.ok;
    } catch (error) {
      set({ ok: false, message: errorDetail(error) ?? "Request failed." });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;
  const off = !status.enabled;
  const verified = bot !== null && status.tokenSet;
  const hasChat = status.chatId !== "" && !status.chatIdInvalid;

  const verify = async () => {
    const draft = tokenDraft.trim();
    if (draft) {
      setBot(null);
      if (!(await save({ token: draft }))) return;
      setTokenDraft("");
    }
    await step(setTokenResult, async () => {
      const result = await rpc.call("telegramVerify", {});
      setBot(result.ok ? (result.botUsername ?? "bot") : null);
      return result;
    });
  };
  const detect = () =>
    step(setChatResult, async () => {
      const result = await rpc.call("telegramFindChats", {});
      setChats(result.chats);
      return result;
    });
  const useChat = (chatId: string) =>
    step(setChatResult, async () => {
      const result = await rpc.call("telegramUseChat", { chatId });
      if (result.ok) {
        setChats([]);
        setStatus(await rpc.call("getTelegramStatus", {}));
        setTestResult(null);
      }
      return result;
    });
  const sendTest = () => step(setTestResult, () => rpc.call("telegramSendTest", {}));

  const chatLabel = hasChat
    ? `Sending to chat ${status.chatId}.`
    : status.chatIdInvalid
      ? "The saved chat id is not valid. Detect the chat again, or enter a number or @channel name."
      : "No chat chosen yet.";
  const testHint = !status.tokenSet
    ? "Add and verify the bot token first."
    : !verified
      ? "Verify the token first."
      : !hasChat
        ? "Pick a chat first."
        : "Sends one message to the chosen chat, even in quiet hours.";
  const quietHint = status.quietInvalid
    ? "Quiet hours are ignored: set both start and end as HH:MM, or clear both."
    : status.quietNow
      ? `Quiet hours are active now (${status.quietStart} to ${status.quietEnd}).`
      : "Nothing is sent in this window. May wrap midnight, for example 22:00 to 07:00. Leave both empty for none.";

  return (
    <SettingsGroup title="Telegram">
      <SwitchRow
        title="Send reminders to Telegram"
        description="Off by default. A reminder still unanswered is also sent to your chat, one message per check. Needs reminders on. Off: no request to Telegram."
        checked={status.enabled}
        onChange={(checked) => {
          void save({ enabled: checked });
          if (!checked) {
            setBot(null);
            setChats([]);
          }
        }}
      />
      <SettingRow
        title="Bot token"
        description={
          status.tokenSet
            ? "A token is stored as a secret and never shown again. Paste a new one to replace it."
            : "From @BotFather. Press Verify to save and check it."
        }
        control={
          <div className="flex items-center gap-2">
            <SecretInput
              label="Bot token"
              stored={status.tokenSet}
              disabled={off || busy}
              placeholder="123456:ABC…"
              draft={tokenDraft}
              onDraft={setTokenDraft}
              onSubmit={() => void verify()}
            />
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={off || busy || (!status.tokenSet && !tokenDraft.trim())}
              onClick={() => void verify()}
            >
              Verify
            </button>
            {status.tokenSet ? (
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={off || busy}
                onClick={() => {
                  void save({ token: null, clearChat: true });
                  setBot(null);
                  setChats([]);
                  setTokenResult(null);
                  setChatResult(null);
                  setTestResult(null);
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
        }
      >
        {tokenResult ? <ResultNote result={tokenResult} /> : null}
      </SettingRow>
      <SettingRow
        title="Chat"
        description={`${chatLabel} Send your bot a message first, then detect. Use a bot no other app reads.`}
        control={
          <div className="flex items-center gap-2">
            <Field
              label="Chat id"
              value=""
              clearOnSave
              placeholder="id or @channel"
              disabled={off || busy || !verified}
              onSave={(value) => value.trim() && void useChat(value.trim())}
            />
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={off || busy || !verified}
              onClick={() => void detect()}
            >
              Detect chat
            </button>
          </div>
        }
      >
        <ResultNote result={chatResult} />
        {chats.length ? (
          <ul className="mt-2 space-y-1">
            {chats.map((chat) => (
              <li key={chat.id} className="flex items-center justify-between gap-3 text-xs text-foreground">
                <span className="min-w-0 truncate">
                  {chat.title}{" "}
                  <span className="text-muted-foreground">
                    ({chat.type}, {chat.id})
                  </span>
                </span>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => void useChat(chat.id)}
                >
                  Use this chat
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </SettingRow>
      <SettingRow
        title="Test message"
        description={testHint}
        control={
          <button
            type="button"
            className={secondaryButtonClass}
            disabled={off || busy || !verified || !hasChat}
            onClick={() => void sendTest()}
          >
            Send test
          </button>
        }
      >
        <ResultNote result={testResult} />
      </SettingRow>
      <SettingRow
        title="Quiet hours"
        description={quietHint}
        control={
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Field
              label="Quiet hours start"
              value={status.quietStart}
              placeholder="22:00"
              short
              disabled={off}
              onSave={(value) => void save({ quietStart: value.trim() })}
            />
            <span>to</span>
            <Field
              label="Quiet hours end"
              value={status.quietEnd}
              placeholder="07:00"
              short
              disabled={off}
              onSave={(value) => void save({ quietEnd: value.trim() })}
            />
          </div>
        }
      />
    </SettingsGroup>
  );
}
