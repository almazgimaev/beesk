import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { createSecretStore } from "./server-secrets";
import { seedSecrets } from "./test-secrets";

const TOKEN = "123456:ABC-secret-token";
const KEY = "sk-secret-key";

const host = (settings: Record<string, string> = {}) => {
  const fake = createFakePluginHost({ pluginId: "beesk", settings });
  let legacy: { get(): Promise<Record<string, string | undefined>> } | undefined;
  // Keep the handle of the old host settings, to see what the migration left in them.
  const bb = {
    ...fake.bb,
    settings: {
      ...fake.bb.settings,
      define: (descriptors: never) => {
        const handle = fake.bb.settings.define(descriptors);
        legacy = handle as never;
        return handle;
      },
    },
  } as typeof fake.bb;
  return { bb, harness: fake.harness, hostValues: () => legacy?.get() };
};
const fileOf = (bb: ReturnType<typeof host>["bb"]) => join(bb.storage.experimental_directory(), "secrets.json");

it("stores, reads and removes a secret in a private file, with no temp file left behind", async () => {
  const { bb } = host();
  const store = createSecretStore(bb, { freshInstall: true });
  expect(await store.get("telegramBotToken")).toBeUndefined();
  await store.set("telegramBotToken", `  ${TOKEN}\n`);
  await store.set("openaiApiKey", KEY);
  expect(await store.get("telegramBotToken")).toBe(TOKEN);
  expect(statSync(fileOf(bb)).mode & 0o777).toBe(0o600);
  expect(statSync(bb.storage.experimental_directory()).mode & 0o777).toBe(0o700);
  expect(readdirSync(bb.storage.experimental_directory())).toEqual(["secrets.json"]);
  await store.set("telegramBotToken", null);
  await store.set("openaiApiKey", "  ");
  expect(await store.get("telegramBotToken")).toBeUndefined();
  expect(await store.get("openaiApiKey")).toBeUndefined();
});

it("keeps every value when writes arrive together, and tells listeners", async () => {
  const { bb } = host();
  const store = createSecretStore(bb, { freshInstall: true });
  const listener = vi.fn();
  store.onChange(listener);
  await Promise.all([store.set("telegramBotToken", TOKEN), store.set("openaiApiKey", KEY)]);
  expect([await store.get("telegramBotToken"), await store.get("openaiApiKey")]).toEqual([TOKEN, KEY]);
  expect(listener).toHaveBeenCalledTimes(2);
});

it("reads a damaged file as empty and repairs it on the next write", async () => {
  const { bb } = host();
  const store = createSecretStore(bb, { freshInstall: true });
  await store.set("openaiApiKey", KEY);
  writeFileSync(fileOf(bb), "{not json");
  expect(await store.get("openaiApiKey")).toBeUndefined();
  await store.set("telegramBotToken", TOKEN);
  expect(await store.get("telegramBotToken")).toBe(TOKEN);
});

it("moves old host-setting secrets into the file once and unsets them", async () => {
  const { bb, hostValues } = host({ telegramBotToken: TOKEN, openaiApiKey: KEY });
  const store = createSecretStore(bb);
  expect(await store.get("telegramBotToken")).toBe(TOKEN);
  expect(await store.get("openaiApiKey")).toBe(KEY);
  expect(await hostValues()).toEqual({});
  expect(await bb.storage.kv.get("secrets.migrated")).toBe(true);
  // A second start does nothing, even if the host setting is set again: the stored value wins and stays.
  await store.set("telegramBotToken", "654321:NEW");
  const again = createSecretStore(bb);
  expect(await again.get("telegramBotToken")).toBe("654321:NEW");
});

it("does not overwrite a value that is already stored, and migrates a single secret", async () => {
  const { bb, hostValues } = host({ openaiApiKey: KEY, telegramBotToken: "old:token" });
  await seedSecrets(bb, { telegramBotToken: TOKEN });
  await bb.storage.kv.delete("secrets.migrated");
  const store = createSecretStore(bb);
  expect(await store.get("telegramBotToken")).toBe(TOKEN);
  expect(await store.get("openaiApiKey")).toBe(KEY);
  expect(await hostValues()).toEqual({});
});

it("a failed move leaves the flag unset so the next start tries again", async () => {
  const { bb } = host({ telegramBotToken: TOKEN });
  const broken = { ...bb, storage: { ...bb.storage, experimental_directory: () => "/dev/null/nope" } } as typeof bb;
  const store = createSecretStore(broken);
  await store.ready;
  expect(await bb.storage.kv.get("secrets.migrated")).toBeUndefined();
});

it("a fresh install declares no host settings at all and writes no file until a secret is set", async () => {
  const { bb, harness } = host();
  const store = createSecretStore(bb, { freshInstall: true });
  await store.ready;
  expect(harness.inspection.registrations.settingsDescriptors).toEqual({});
  expect(existsSync(fileOf(bb))).toBe(false);
});

it("an already migrated install declares no host settings either", async () => {
  const { bb, harness } = host();
  await bb.storage.kv.set("secrets.migrated", true);
  await createSecretStore(bb).ready;
  expect(harness.inspection.registrations.settingsDescriptors).toEqual({});
});
