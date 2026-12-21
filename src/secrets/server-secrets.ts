import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** The secrets Beesk keeps. Values never leave the server: RPCs report only whether one is stored. */
export type SecretName = "telegramBotToken" | "openaiApiKey";
const NAMES: readonly SecretName[] = ["telegramBotToken", "openaiApiKey"];

const FILE = "secrets.json";
const KV_MIGRATED = "secrets.migrated";

export interface SecretStore {
  /** Settles when the one-time move of old host-setting secrets is done. */
  ready: Promise<void>;
  /** The stored value, trimmed; undefined when none. */
  get(name: SecretName): Promise<string | undefined>;
  /** Store a value, or remove it with null or a blank string. */
  set(name: SecretName, value: string | null): Promise<void>;
  onChange(listener: () => void): void;
}

/**
 * Where Beesk keeps its API secrets: one JSON file in the plugin's own directory (mode 0600 in a 0700 folder,
 * written through a temp file and a rename so a crash never leaves half a file). The host removes the
 * directory when the plugin is uninstalled. Nothing here logs a value, and a damaged file reads as empty.
 *
 * Older builds kept the two secrets as host settings, which the host listed in its own Configuration block.
 * They are copied into the file once and unset; a fresh install has nothing to copy, so the old fields are
 * never declared there.
 */
export function createSecretStore(
  bb: Pick<BbPluginApi, "storage" | "settings" | "log">,
  options: { freshInstall?: boolean } = {},
): SecretStore {
  const listeners = new Set<() => void>();
  const path = () => join(bb.storage.experimental_directory(), FILE);
  let queue: Promise<unknown> = Promise.resolve();
  /** One operation at a time, so two quick writes cannot lose each other's change. */
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  async function read(): Promise<Partial<Record<SecretName, string>>> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path(), "utf8"));
    } catch {
      return {};
    }
    if (typeof raw !== "object" || raw === null) return {};
    const out: Partial<Record<SecretName, string>> = {};
    for (const name of NAMES) {
      const value = (raw as Record<string, unknown>)[name];
      if (typeof value === "string" && value.trim() !== "") out[name] = value.trim();
    }
    return out;
  }

  async function write(values: Partial<Record<SecretName, string>>): Promise<void> {
    const file = path();
    const dir = join(file, "..");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const temp = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(values), { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  const store: SecretStore = {
    ready: Promise.resolve(),
    get: async (name) => {
      await store.ready;
      return serial(async () => (await read())[name]);
    },
    set: async (name, value) => {
      await store.ready;
      await serial(async () => {
        const values = await read();
        const next = value?.trim();
        if (next) values[name] = next;
        else delete values[name];
        await write(values);
      });
      for (const listener of listeners) listener();
    },
    onChange: (listener) => void listeners.add(listener),
  };

  /** Copy a value that an older build kept as a host setting, unless the file already has one, then unset it. */
  async function migrate(): Promise<void> {
    if ((await bb.storage.kv.get(KV_MIGRATED)) !== undefined) return;
    if (options.freshInstall) {
      await bb.storage.kv.set(KV_MIGRATED, true);
      return;
    }
    const legacy = bb.settings.define({
      telegramBotToken: { type: "string", secret: true, label: "Telegram bot token" },
      openaiApiKey: { type: "string", secret: true, label: "OpenAI API key" },
    });
    const old = await legacy.get();
    await serial(async () => {
      const values = await read();
      let changed = false;
      for (const name of NAMES) {
        const value = old[name]?.trim();
        if (value && !values[name]) {
          values[name] = value;
          changed = true;
        }
      }
      if (changed) await write(values);
    });
    await legacy.experimental_set({ telegramBotToken: null, openaiApiKey: null });
    await bb.storage.kv.set(KV_MIGRATED, true);
  }
  store.ready = migrate().catch((error) => bb.log.warn(`Beesk secrets were not migrated: ${String(error)}`));
  return store;
}
