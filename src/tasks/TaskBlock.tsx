import { Markdown, useRpc, type ExperimentalCodeFenceRendererProps } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { useBeeskListMounted } from "../sidebar/lib/list-presence";
import { useTaskColors, useThread } from "./bb-sdk";
import type { tasksRpcContract } from "./contract";
import { TASK_COLOR_NAMES, THREAD_ID } from "./palette";

export function parseFence(code: string): { threadId: string | null; name: string; body: string } {
  const newline = code.indexOf("\n");
  const head = (newline === -1 ? code : code.slice(0, newline)).trim();
  const body = newline === -1 ? "" : code.slice(newline + 1);
  const [first = "", ...rest] = head.split(/\s+/);
  if (THREAD_ID.test(first)) return { threadId: first, name: rest.join(" ") || "Task", body };
  return { threadId: null, name: head || "Notes", body };
}

/**
 * A ```task block: first line `<thread id> <name>`, then Markdown. Painted with
 * the task thread's colour, or neutral grey when it has none yet. The thread
 * that is the task's parent grants the colour on first render. Any other chat,
 * and a first line without a thread id, gets bb's own code block.
 */
export function TaskBlock({ code, message, Original }: ExperimentalCodeFenceRendererProps) {
  const { threadId, name, body } = parseFence(code);
  const beeskSelected = useBeeskListMounted(); // not the selected list: plain bb code block, no reads, no claims
  const colors = useTaskColors(threadId && beeskSelected ? [threadId] : []);
  const task = useThread(beeskSelected ? (threadId ?? "") : "");
  const rpc = useRpc<typeof tasksRpcContract>();
  const claimed = useRef(false);
  const isParent = beeskSelected && task.status === "ready" && task.thread.parentThreadId === message.threadId;
  const entry = threadId ? colors?.[threadId] : undefined;
  const known = entry?.color;
  useEffect(() => {
    if (!beeskSelected || !threadId || known || !isParent || claimed.current) return;
    if (colors === undefined) return; // wait for the first read
    claimed.current = true;
    rpc.call("claimTaskColor", { threadId }).catch(() => {
      claimed.current = false;
    });
  }, [beeskSelected, threadId, known, isParent, colors, rpc]);
  if (!beeskSelected || !threadId) return <Original />;
  if (!known && !isParent) return <Original />;
  return (
    <section className="beesk-task-block not-prose" data-beesk-task-color={known}>
      <div className="beesk-task-block-name" title={known ? `${threadId} · ${TASK_COLOR_NAMES[known]}` : threadId}>
        {name}
      </div>
      {body.trim() === "" ? null : <Markdown content={body} />}
    </section>
  );
}
