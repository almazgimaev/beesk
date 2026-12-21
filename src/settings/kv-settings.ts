import type { BbPluginApi, PluginSettingDescriptor, PluginSettingsValues } from "@get-bb/plugin-sdk";

/**
 * Non-secret settings of a Beesk feature, kept as one JSON object in the plugin's kv store. They are changed
 * only through Beesk's own settings cards, so the host's flat "Configuration" block lists secrets only. `read`
 * turns whatever is stored (possibly nothing, possibly an older shape) into a complete, valid value.
 */
export function createKvSettings<T extends object>(
  bb: Pick<BbPluginApi, "storage">,
  key: string,
  read: (raw: unknown) => T,
) {
  const listeners = new Set<(next: T) => void>();
  const get = async (): Promise<T> => read(await bb.storage.kv.get(key));
  return {
    get,
    /** Merge a patch into the stored value, then tell listeners. */
    async set(patch: Partial<T>): Promise<T> {
      const next = read({ ...(await get()), ...patch });
      await bb.storage.kv.set(key, next as never);
      for (const listener of listeners) listener(next);
      return next;
    },
    onChange(listener: (next: T) => void) {
      listeners.add(listener);
    },
  };
}

/**
 * One-time copy of values that older builds kept as host settings. `bb.storage.migrate` runs SQL against the
 * plugin database and cannot see host settings, so the step is recorded in kv instead: the flag is written
 * only after the copy and the unset succeed, and a repeat run does nothing. The legacy descriptors are
 * declared only while the step is pending, so once it is done the host no longer lists those fields.
 */
export async function migrateLegacySettings<Ds extends Record<string, PluginSettingDescriptor>>(
  bb: Pick<BbPluginApi, "storage" | "settings">,
  flagKey: string,
  legacy: Ds,
  copy: (values: PluginSettingsValues<Ds>) => Promise<void>,
  /** A brand-new install has nothing to copy: the step is recorded as done and the old fields are never declared. */
  freshInstall = false,
): Promise<boolean> {
  if ((await bb.storage.kv.get(flagKey)) !== undefined) return false;
  if (freshInstall) {
    await bb.storage.kv.set(flagKey, true);
    return false;
  }
  const handle = bb.settings.define(legacy);
  await copy(await handle.get());
  await handle.experimental_set(Object.fromEntries(Object.keys(legacy).map((name) => [name, null])) as never);
  await bb.storage.kv.set(flagKey, true);
  return true;
}
