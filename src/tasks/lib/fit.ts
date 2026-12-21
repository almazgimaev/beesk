const CHIP_GAP = 6; // gap-1.5
const MORE_RESERVE = 30; // room for "+NN"

/** Pure fit: how many leading chips fit into `available` px, reserving room for "+N" when some are left out. */
export function fitCount(widths: number[], available: number): number {
  if (widths.length === 0) return 0;
  let used = 0;
  for (let i = 0; i < widths.length; i++) {
    used += (i ? CHIP_GAP : 0) + (widths[i] ?? 0);
    const reserve = i < widths.length - 1 ? CHIP_GAP + MORE_RESERVE : 0;
    if (used + reserve > available) return Math.max(1, i);
  }
  return widths.length;
}
