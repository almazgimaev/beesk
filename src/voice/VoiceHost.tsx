import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import { isNotice, NOTICE_CHANNEL, type Notice } from "../notify/notice";
import { toast } from "../sidebar/lib/toast";
import { useBeeskListMounted } from "../sidebar/lib/list-presence";
import { VOICE_CALL_CHANNEL, VOICE_ENABLED_CHANNEL, VOICE_REPLY_CHANNEL } from "./channels";
import type { voiceRpcContract } from "./contract";
import { createCallController } from "./lib/call";
import { setVoiceActions, setVoiceEnabled } from "./lib/gate";

/** Notices worth hearing during a call. Reminders and finished-thread pings stay visual. */
const SPOKEN_KINDS: ReadonlySet<Notice["kind"]> = new Set(["offer", "info", "error", "blocked"]);

const spokenNotice = (notice: Notice) =>
  notice.offerFor ? `${notice.title}. ${notice.body} Say transfer or later.` : `${notice.title}. ${notice.body}`;

/** Owns the one call of this window. Mounted only while voice is on and Beesk is the selected list. */
function VoiceRuntime() {
  const rpc = useRpc<typeof voiceRpcContract>();
  const controller = useMemo(
    () =>
      createCallController(
        {
          begin: (sessionId) => rpc.call("voiceBegin", { sessionId }),
          end: (sessionId) => rpc.call("voiceEnd", { sessionId }),
          connect: (sessionId, offer) => rpc.call("voiceConnect", { sessionId, offer }),
          deliver: (sessionId, id, text) => rpc.call("voiceDeliver", { sessionId, id, text }),
          replies: (sessionId, after) => rpc.call("voiceReplies", { sessionId, after }),
        },
        { error: (text) => toast.error(text), info: (text) => toast.message(text) },
      ),
    [rpc],
  );

  useRealtime(VOICE_REPLY_CHANNEL, () => controller.refresh());
  useRealtime(VOICE_CALL_CHANNEL, () => controller.refresh());
  // The core popup shows the notice; during a call it is also read aloud.
  useRealtime(NOTICE_CHANNEL, (payload: unknown) => {
    if (isNotice(payload) && SPOKEN_KINDS.has(payload.kind)) controller.say(spokenNotice(payload));
  });

  useEffect(() => {
    setVoiceActions({ toggle: () => controller.toggle(), mute: () => controller.mute() });
    return () => {
      setVoiceActions(null);
      controller.dispose();
    };
  }, [controller]);
  return null;
}

function WithList() {
  return useBeeskListMounted() ? <VoiceRuntime /> : null;
}

/**
 * The always-mounted voice host (an app overlay). With voice off it draws nothing, starts nothing and holds
 * no timer or listener: it only reads the setting from Beesk's own server (one local call, no network) and
 * mirrors it into a flag for the call button and palette commands.
 */
export function VoiceHost() {
  const rpc = useRpc<typeof voiceRpcContract>();
  const [enabled, setEnabled] = useState(false);
  const [stamp, setStamp] = useState(0);
  useRealtime(VOICE_ENABLED_CHANNEL, () => setStamp((n) => n + 1));
  useEffect(() => {
    let cancelled = false;
    rpc.call("getVoiceSettings", {}).then(
      (state) => !cancelled && setEnabled(state.enabled),
      () => !cancelled && setEnabled(false),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, stamp]);
  useEffect(() => {
    setVoiceEnabled(enabled);
    return () => setVoiceEnabled(false);
  }, [enabled]);
  return enabled ? <WithList /> : null;
}
