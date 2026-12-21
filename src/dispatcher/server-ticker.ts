import type { BbPluginApi } from "@get-bb/plugin-sdk";

const TICK_MS = 60_000;

/**
 * A one-shot timer chain that exists only while there is something to do. `kick()` arms the next pass when
 * `wanted()` is true; after each pass it re-checks. With nothing pending there is no timer at all, so a
 * disabled dispatcher costs nothing. The timer is cleared when the plugin is disposed.
 */
export function createTicker(
  bb: BbPluginApi,
  options: { wanted: () => boolean; run: () => Promise<void>; intervalMs?: number },
) {
  const interval = options.intervalMs ?? TICK_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const kick = () => {
    if (disposed || timer !== null || !options.wanted()) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        await options.run();
      } catch (error) {
        bb.log.warn(`Dispatcher pass failed: ${String(error)}`);
      }
      kick();
    }, interval);
    timer.unref?.();
  };

  bb.onDispose(() => {
    disposed = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  });

  return { kick, armed: () => timer !== null };
}
