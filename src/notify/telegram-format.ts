// Pure helpers for the Telegram channel: HTML escaping, message layout and quiet hours.

import type { Notice } from "./notice";

/** Telegram rejects a message over 4096 characters (after entity parsing). */
export const TELEGRAM_TEXT_LIMIT = 4096;
const TITLE_LIMIT = 300;

/** The three characters Telegram's HTML parse mode requires to be escaped. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Cut escaped text without splitting an entity such as `&amp;`. */
function cutEscaped(escaped: string, max: number): string {
  if (escaped.length <= max) return escaped;
  let cut = escaped.slice(0, Math.max(0, max - 1));
  const amp = cut.lastIndexOf("&");
  if (amp > cut.lastIndexOf(";")) cut = cut.slice(0, amp);
  return `${cut}…`;
}

/** One message for one (already aggregated) notice: bold title, then the body. Always valid HTML, never too long. */
export function formatNotice(notice: Pick<Notice, "title" | "body">): string {
  const head = `<b>${cutEscaped(escapeHtml(notice.title), TITLE_LIMIT)}</b>`;
  const body = notice.body.trim();
  if (!body) return head;
  const room = TELEGRAM_TEXT_LIMIT - head.length - 1;
  return `${head}\n${cutEscaped(escapeHtml(body), room)}`;
}

/** "HH:MM" (24 h) to minutes after midnight; anything else is null. */
export function parseClock(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * True when `now` (local time) is inside the quiet window `[start, end)`. A window that wraps midnight
 * (22:00 to 07:00) works. An empty or invalid bound, or equal bounds, means there are no quiet hours.
 */
export function inQuietHours(now: Date, start: string, end: string): boolean {
  const from = parseClock(start);
  const to = parseClock(end);
  if (from === null || to === null || from === to) return false;
  const minute = now.getHours() * 60 + now.getMinutes();
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** A Telegram chat id: a number (groups are negative) or a public `@channel` name. */
export function isChatId(value: string): boolean {
  return /^-?\d{1,20}$/.test(value) || /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value);
}
