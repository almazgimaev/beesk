import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { createKvSettings, migrateLegacySettings } from "./kv-settings";

const legacy = {
  featureOn: { type: "boolean", label: "On", default: false },
  featureName: { type: "string", label: "Name", default: "x" },
} as const;

it("copies the old host settings once: a second run does nothing and cannot overwrite later changes", async () => {
  const { bb } = createFakePluginHost({ pluginId: "beesk", settings: { featureOn: true, featureName: "old" } });
  const store = createKvSettings(bb, "feature", (raw) => ({ ...{ on: false, name: "x" }, ...(raw as object) }));
  const copy = vi.fn(async (values: { featureOn: boolean; featureName: string }) => {
    await store.set({ on: values.featureOn, name: values.featureName });
  });
  expect(await migrateLegacySettings(bb, "feature.migrated", legacy, copy)).toBe(true);
  expect(await store.get()).toEqual({ on: true, name: "old" });
  await store.set({ on: false });
  // A second start finds the flag first: the legacy fields are not even declared again.
  expect(await migrateLegacySettings(bb, "feature.migrated", legacy, copy)).toBe(false);
  expect(copy).toHaveBeenCalledTimes(1);
  expect(await store.get()).toEqual({ on: false, name: "old" });
});

it("leaves the flag unset when the copy fails, so the next start tries again", async () => {
  const { bb } = createFakePluginHost({ pluginId: "beesk", settings: { featureOn: true } });
  await expect(
    migrateLegacySettings(bb, "feature.migrated", legacy, async () => {
      throw new Error("disk full");
    }),
  ).rejects.toThrow("disk full");
  expect(await bb.storage.kv.get("feature.migrated")).toBeUndefined();
});

it("merges a patch, notifies listeners and survives a damaged stored value", async () => {
  const { bb } = createFakePluginHost({ pluginId: "beesk" });
  const store = createKvSettings(bb, "feature", (raw) => ({
    on: typeof raw === "object" && raw !== null && (raw as { on?: unknown }).on === true,
  }));
  const seen: boolean[] = [];
  store.onChange((next) => seen.push(next.on));
  await bb.storage.kv.set("feature", "garbage" as never);
  expect(await store.get()).toEqual({ on: false });
  await store.set({ on: true });
  expect(seen).toEqual([true]);
  expect(await store.get()).toEqual({ on: true });
});

it("on a fresh install records the step as done without declaring the old fields", async () => {
  const { bb } = createFakePluginHost({ pluginId: "beesk", settings: { featureOn: true } });
  const copy = vi.fn(async () => {});
  expect(await migrateLegacySettings(bb, "feature.migrated", legacy, copy, true)).toBe(false);
  expect(copy).not.toHaveBeenCalled();
  expect(await bb.storage.kv.get("feature.migrated")).toBe(true);
});
