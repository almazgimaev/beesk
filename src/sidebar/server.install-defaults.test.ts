import { expect, it } from "vitest";
import plugin from "./server";
import { DEFAULT_SIDEBAR_SETTINGS } from "./sidebar-settings-values";
import { createFakePluginHost, disposers, legacySettings } from "./test-server";

// The defaults every install takes until it saves its own settings.
const NEW_DEFAULTS = {
  dockShelves: true,
  childSortField: "created",
  childSortDirection: "descending",
  childIconStyle: "provider",
  projectColorsEnabled: true,
  projectColorDisplay: "none",
};

// The values these settings had before the new defaults.
const OLD_DEFAULTS = {
  dockShelves: false,
  childSortField: "created",
  childSortDirection: "ascending",
  childIconStyle: "disc",
  projectColorsEnabled: false,
  projectColorDisplay: "all",
};

type Host = ReturnType<typeof createFakePluginHost>;

async function start(host: Host) {
  await plugin(host.bb);
  disposers.push(() => host.harness.lifecycle.dispose());
  return host;
}

function markers(host: Host) {
  return host.bb.storage
    .database()
    .prepare("SELECT name FROM install_defaults ORDER BY name")
    .all()
    .map((row) => (row as { name: string }).name);
}

/** An install with sidebar data from before these migrations: the first release's table and one row. */
function existingInstall(options: Parameters<typeof createFakePluginHost>[0] = { pluginId: "beesk" }) {
  const host = createFakePluginHost(options);
  host.bb.storage.database().exec(
    `CREATE TABLE thread_lifecycle (thread_id TEXT PRIMARY KEY, settled_at INTEGER, snoozed_until INTEGER, snoozed_at INTEGER);
       INSERT INTO thread_lifecycle VALUES ('thr_old', 1, NULL, NULL);`,
  );
  return host;
}

it("gives a new install the new defaults, with automatic settling off", async () => {
  const host = await start(createFakePluginHost({ pluginId: "beesk" }));
  await expect(host.harness.behavior.callRpc("getSidebarSettings", {})).resolves.toEqual({
    ...DEFAULT_SIDEBAR_SETTINGS,
    ...NEW_DEFAULTS,
    autoSettleInactive: false,
    autoSettleOnMerge: false,
  });
  expect(markers(host)).toEqual([]);

  // Data added later changes nothing.
  host.bb.storage
    .database()
    .prepare("INSERT INTO thread_lifecycle (thread_id, settled_at) VALUES (?, ?)")
    .run("thr", 1);
  const reloaded = await host.harness.lifecycle.reload(plugin);
  disposers.push(() => reloaded.harness.lifecycle.dispose());
  expect(markers(reloaded)).toEqual([]);
  await expect(reloaded.harness.behavior.callRpc("getSidebarSettings", {})).resolves.toMatchObject({
    autoSettleInactive: false,
  });
});

it("keeps automatic settling off when rows exist before the first migration", async () => {
  const host = await start(existingInstall());
  await expect(host.harness.behavior.callRpc("getSidebarSettings", {})).resolves.toEqual({
    ...DEFAULT_SIDEBAR_SETTINGS,
    ...NEW_DEFAULTS,
    autoSettleInactive: false,
    autoSettleOnMerge: false,
  });
});

it("keeps automatic settling off when legacy settings are imported without it", async () => {
  const host = await start(
    existingInstall({
      pluginId: "beesk",
      sdk: { plugins: { getSettings: legacySettings({ snoozePresets: "20m, 6h" }) } },
    }),
  );
  await expect(host.harness.behavior.callRpc("getSidebarSettings", {})).resolves.toMatchObject({
    snoozePresets: "20m, 6h",
    autoSettleInactive: false,
    autoSettleOnMerge: false,
    ...NEW_DEFAULTS,
  });
});

it.each([
  ["a new install", () => createFakePluginHost({ pluginId: "beesk" })],
  ["an install with rows before the first migration", () => existingInstall()],
])("keeps saved settings as stored on %s", async (_, create) => {
  const host = await start(create());
  // Each value differs from the default this install would otherwise get.
  const saved = { ...DEFAULT_SIDEBAR_SETTINGS, ...OLD_DEFAULTS, autoSettleInactive: true };
  await host.harness.behavior.callRpc("updateSidebarSettings", saved);
  const reloaded = await host.harness.lifecycle.reload(plugin);
  disposers.push(() => reloaded.harness.lifecycle.dispose());
  await expect(reloaded.harness.behavior.callRpc("getSidebarSettings", {})).resolves.toEqual(saved);
});
