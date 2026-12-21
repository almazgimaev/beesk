import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { NOTICE_CHANNEL, type Notice } from "./notice";

/** Bundled BB plugin that fans notices out to desktop, web and mobile clients. Optional. */
const PUSH_PLUGIN_ID = "push-notifications";
const pushResult = z.object({ ok: z.literal(true), channels: z.array(z.string()) });

/**
 * An escalation channel for reminders that are still unanswered, such as Telegram (a later increment).
 * `send` returns true when the message was delivered, false when the channel is unconfigured or out of
 * hours or failed; a false result keeps the reminder for a retry.
 */
interface EscalationChannel {
  id: string;
  send(notice: Notice): Promise<boolean>;
}

type NoticeInput = Omit<Notice, "id"> & { id?: string };

interface ReminderOutcome {
  /** True when an escalation channel was tried and did not deliver. */
  retry: boolean;
  /** True when at least one escalation channel delivered the notice. */
  escalated: boolean;
}

/**
 * Notification fan-out. The in-app popup is always on: the notice is published to the connected clients,
 * and the popup overlay shows it. Desktop delivery goes through the bundled push-notifications plugin only
 * when the user turned it on and the plugin answers; a missing or failing plugin is skipped silently.
 */
export function createNotifier(bb: BbPluginApi, desktopEnabled: () => boolean) {
  const channels = new Map<string, EscalationChannel>();

  const desktop = async (notice: Notice): Promise<boolean> => {
    if (!desktopEnabled()) return false;
    try {
      const result = await bb.sdk.plugins.callRpc({
        pluginId: PUSH_PLUGIN_ID,
        method: "notifications.send",
        input: { title: notice.title, body: notice.body, ...(notice.threadId ? { threadId: notice.threadId } : {}) },
        outputSchema: pushResult,
      });
      return result.channels.length > 0;
    } catch {
      bb.log.warn("Desktop notification unavailable");
      return false;
    }
  };

  const popup = (notice: Notice) => {
    try {
      bb.realtime.publish(NOTICE_CHANNEL, notice);
    } catch (error) {
      bb.log.warn(`Could not publish a notice: ${String(error)}`);
    }
  };

  return {
    /** Show a notice now: popup always, desktop when enabled. */
    async publish(input: NoticeInput): Promise<Notice> {
      const notice: Notice = { ...input, id: input.id ?? randomUUID() };
      popup(notice);
      await desktop(notice);
      return notice;
    },

    /** An unanswered-reminder notice: also offered to every registered escalation channel. */
    async remind(input: NoticeInput): Promise<ReminderOutcome> {
      const notice = await this.publish(input);
      let retry = false;
      let escalated = false;
      for (const channel of channels.values()) {
        try {
          if (await channel.send(notice)) escalated = true;
          else retry = true;
        } catch {
          retry = true;
        }
      }
      return { retry, escalated };
    },

    /** Interface hook for later channels (Telegram). Returns an unregister function. */
    registerChannel(channel: EscalationChannel): () => void {
      channels.set(channel.id, channel);
      return () => channels.delete(channel.id);
    },
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
