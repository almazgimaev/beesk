import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useCallback } from "react";
import type { dispatcherRpcContract } from "../dispatcher/contract";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { isNotice, NOTICE_CHANNEL, type Notice } from "./notice";

const OFFER_DURATION_MS = 60_000;
const NOTICE_DURATION_MS = 12_000;

/**
 * The in-app popup. Mounted once per app window by the overlay slot, it draws nothing itself: it turns
 * each notice the server publishes into a toast. A transfer offer gets Transfer and Later buttons.
 */
export function NoticeOverlay() {
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof dispatcherRpcContract>();

  const choose = useCallback(
    (thread: string, action: "transfer" | "later") =>
      rpc.call("dispatcherChoice", { thread, action }).then(
        (result) => {
          if (result.message) toast.message(result.message);
        },
        (error) => toast.error("Could not answer the offer", { description: errorDetail(error) }),
      ),
    [rpc],
  );

  const show = useCallback(
    (notice: Notice) => {
      const open = notice.threadId
        ? { label: "Open", onClick: () => navigate.toThread(notice.threadId as string) }
        : undefined;
      if (notice.offerFor) {
        const thread = notice.offerFor;
        toast.message(notice.title, {
          id: notice.id,
          description: notice.body,
          duration: OFFER_DURATION_MS,
          action: { label: "Transfer", onClick: () => void choose(thread, "transfer") },
          cancel: { label: "Later", onClick: () => void choose(thread, "later") },
        });
        return;
      }
      const options = { id: notice.id, description: notice.body, duration: NOTICE_DURATION_MS, action: open };
      if (notice.kind === "error") toast.error(notice.title, options);
      else toast.message(notice.title, options);
    },
    [choose, navigate],
  );

  useRealtime(NOTICE_CHANNEL, (payload: unknown) => {
    if (isNotice(payload)) show(payload);
  });
  return null;
}
