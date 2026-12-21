import type { ThreadRecoveryState } from "./contract";

type LimitRows = Record<string, ThreadRecoveryState | null>;

/** Structural equality for JSON-shaped values (limit states are plain data from an RPC answer). */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => key in right && sameData(left[key], right[key]));
}

/**
 * The previous rows object when nothing in `next` differs. Every consumer row reads the rows through context, so a
 * refresh that returned the same answer as a fresh object would re-render the whole list for no visible change.
 */
export function keepIfSameRows(previous: LimitRows, next: LimitRows): LimitRows {
  return sameData(previous, next) ? previous : next;
}
