import { useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { errorDetail, toast } from "../sidebar/lib/toast";
import { useSidebarThreads } from "../sidebar/bb-sdk";
import type { dispatcherRpcContract } from "./contract";
import { BROWSER_EVENTS } from "../sidebar/lib/browser-events";
import { useDispatcherGroupsData } from "./bb-sdk";

// One first-run check per page load (session); the server call is idempotent anyway.
let ensured = false;

/**
 * Handles the "Go to Beesk" and "Set as dispatcher" commands. Mounted with the
 * Beesk list, so it is alive on any thread. No dispatcher (or an
 * archived/hidden one) gives a toast and no navigation. Each listener cancels
 * the event so the command knows someone handled it.
 */
export function useGoToBeesk() {
  const { threads } = useSidebarThreads();
  const dispatcherId = useDispatcherGroupsData(true)?.thread;
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof dispatcherRpcContract>();
  // Mounted only while Beesk is the selected list: on a clean install the server creates the dispatcher once.
  useEffect(() => {
    if (ensured) return;
    ensured = true;
    rpc.call("ensureDispatcher", {}).catch(() => {
      ensured = false; // retry on the next mount
    });
  }, [rpc]);
  useEffect(() => {
    const onGo = (event: Event) => {
      event.preventDefault();
      const dispatcher = threads.find((t) => t.id === dispatcherId && !t.isArchived && !t.isHidden);
      if (!dispatcher) {
        toast.error("Beesk: no current dispatcher");
        return;
      }
      navigate.toThread(dispatcher.id);
    };
    const onSet = (event: Event) => {
      event.preventDefault();
      const threadId = (event as CustomEvent<{ threadId: string }>).detail.threadId;
      rpc.call("setDispatcher", { threadId }).then(
        () => toast.success("Beesk: dispatcher set"),
        (error) => toast.error("Could not set the dispatcher", { description: errorDetail(error) }),
      );
    };
    window.addEventListener(BROWSER_EVENTS.goToBeesk, onGo);
    window.addEventListener(BROWSER_EVENTS.setDispatcher, onSet);
    return () => {
      window.removeEventListener(BROWSER_EVENTS.goToBeesk, onGo);
      window.removeEventListener(BROWSER_EVENTS.setDispatcher, onSet);
    };
  }, [threads, dispatcherId, navigate, rpc]);
}
