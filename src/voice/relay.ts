// Pure helpers for the call relay. No Node, no React: shared by the server and the browser.

/** Only collapse ASR whitespace. Words such as "no", "stop" and "cancel" carry intent. */
export function transcriptText(text: string) {
  return text.replace(/\s+/gu, " ").trim();
}

/** The most that is ever read aloud for one passage, ellipsis included. */
export const SPOKEN_MAX_CHARS = 300;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function stripMarkdown(text: string) {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/\*+/gu, "")
    .trim();
}

const FENCED_CODE = /(```|~~~)[\s\S]*?(?:\1|$)/gu;
const INLINE_CODE = /`[^`\n]*`/gu;
const LINK = /\b(?:https?|ftp|file):\/\/\S+|\bwww\.\S+/giu;
// /usr/local/bin, ~/notes/a.md, ./src/a.ts, ../x/y, C:\Users\a\b. A lone "and/or" has no leading slash and stays.
const ABSOLUTE_PATH = /(?:^|(?<=[\s(\["']))(?:~|\.{1,2})?\/[\w.@~+-]+(?:\/[\w.@~+-]*)+|\b[A-Za-z]:\\[^\s]+/gu;
const HEX_RUN = /\b[0-9a-f]{16,}\b/giu;
const BASE64_RUN = /[A-Za-z0-9+/_=-]{32,}/gu;

/**
 * Make text fit to be spoken: code, links, file paths and long opaque strings are noise when read aloud, so they
 * are dropped, and the passage is cut to {@link SPOKEN_MAX_CHARS} at a word boundary. Idempotent.
 */
export function speakable(text: string) {
  const plain = text
    .replace(FENCED_CODE, " ")
    .replace(INLINE_CODE, " ")
    .replace(LINK, " ")
    .replace(ABSOLUTE_PATH, " ")
    .replace(HEX_RUN, " ")
    .replace(BASE64_RUN, " ")
    .replace(/\s+/gu, " ")
    .replace(/\s+([.,;:!?])/gu, "$1")
    .trim();
  if (plain.length <= SPOKEN_MAX_CHARS) return plain;
  const cut = plain.slice(0, SPOKEN_MAX_CHARS - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd()}…`;
}

/**
 * What to read aloud for a dispatcher reply. A line that starts with the lead prefix and a colon ("Voice: Done.")
 * is read alone. Without one, the first paragraph is read. Either way it goes through {@link speakable}.
 */
export function spokenReply(text: string, prefix = "Voice") {
  const lead = text.match(new RegExp(`^\\s*${escapeRegExp(prefix)}:\\s*([^\\n]+)(?:\\n|$)`, "iu"));
  if (lead?.[1]) return speakable(stripMarkdown(lead[1]));
  const prose = text.replace(FENCED_CODE, "\n\n").trim();
  const first = stripMarkdown(prose.split(/\n\s*\n/u).find((part) => speakable(part) !== "") ?? "");
  return speakable(first);
}

type Deliver = (text: string) => Promise<void>;

/**
 * One call's server state: replies waiting to be spoken, and in-order, at-most-once delivery of what the user
 * said. A receipt is kept even after a transport error: replaying a request that may have been accepted could
 * run the same instruction twice.
 */
export function makeCall(deliver: Deliver) {
  const receipts = new Map<string, Promise<boolean>>();
  const replies: string[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  return {
    replies,
    deliverOnce(id: string, rawText: string) {
      const existing = receipts.get(id);
      if (existing) return existing;
      const text = transcriptText(rawText);
      if (!text) return Promise.resolve(false);
      const result = tail.then(async () => {
        await deliver(text);
        return true;
      });
      receipts.set(id, result);
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

type VoiceIntent = "transfer" | "later" | "cancel";

const PHRASES: Record<VoiceIntent, readonly string[]> = {
  transfer: [
    "transfer",
    "transfer now",
    "transfer please",
    "transfer the work",
    "move to a new chat",
    "move to a fresh chat",
  ],
  later: ["later", "not now", "transfer later", "maybe later", "ask me later"],
  cancel: ["cancel", "cancel transfer", "cancel the transfer", "stop the transfer"],
};

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

/**
 * The spoken equivalents of `bb beesk dispatcher transfer`, `later` and `cancel`. Only a whole utterance that
 * is one of these phrases counts, so a sentence that merely contains "later" goes to the dispatcher as is.
 */
export function matchIntent(text: string): VoiceIntent | null {
  const said = normalize(text);
  for (const intent of Object.keys(PHRASES) as VoiceIntent[]) {
    if (PHRASES[intent].includes(said)) return intent;
  }
  return null;
}
