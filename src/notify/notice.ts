// The notice that travels from the server to the in-app popup. Plain values, shared by both sides.

export const NOTICE_CHANNEL = "beesk-notice";

export type NoticeKind = "blocked" | "error" | "finished" | "reminder" | "offer" | "info";

export interface Notice {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  /** The thread a click opens, when the notice is about one. */
  threadId?: string;
  /** A transfer offer: the popup shows Transfer and Later buttons for this dispatcher thread. */
  offerFor?: string;
}

export function isNotice(value: unknown): value is Notice {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.kind === "string" &&
    typeof v.title === "string" &&
    typeof v.body === "string" &&
    (v.threadId === undefined || typeof v.threadId === "string") &&
    (v.offerFor === undefined || typeof v.offerFor === "string")
  );
}
