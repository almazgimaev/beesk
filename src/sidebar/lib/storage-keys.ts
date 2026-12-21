// Lower priorities are evicted first. Existing keys and versions are durable.
export const STORAGE_KEYS = {
  // Runtime start stamps for duration labels.
  workingSince: { key: "beesk:working-since:v1", evictionPriority: 10 },
  // Last RPC inbox order.
  inboxOrder: { key: "beesk:inbox-order-cache:v1", evictionPriority: 20 },
  // Last RPC lifecycle rows.
  lifecycle: { key: "beesk:lifecycle-cache:v1", evictionPriority: 30 },
  // Expanded child parent IDs.
  childExpansion: { key: "beesk:child-expansion:v1", evictionPriority: 40 },
  dispatcherCollapse: { key: "beesk:dispatcher-collapse:v1", evictionPriority: 91 },
  // Collapsed project IDs.
  projectCollapse: { key: "beesk:project-collapse:v1", evictionPriority: 50 },
  // Selected projects in this window's session storage; empty means all.
  projectScope: { key: "beesk:project-scope:v1", evictionPriority: 85 },
  // Project shortcuts saved on this device, in pin order.
  pinnedProjects: { key: "beesk:pinned-projects:v1", evictionPriority: 90 },
  // Project slots in the Active shelf's project view, on this device.
  projectOrder: { key: "beesk:project-order:v1", evictionPriority: 88 },
  environmentCollapse: { key: "beesk:environment-collapse:v1", evictionPriority: 55 },
  environmentGrouping: { key: "beesk:environment-grouping:v1", evictionPriority: 71 },
  // Whether a project with one Active thread still gets a header.
  singleThreadProjectGrouping: { key: "beesk:single-thread-project-grouping:v1", evictionPriority: 72 },
  // Shelf disclosure booleans.
  shelfExpansion: { key: "beesk:shelf-expansion:v1", evictionPriority: 60 },
  // Active shelf sort mode.
  activeSort: { key: "beesk:active-sort:v1", evictionPriority: 70 },
  // Last RPC sidebar settings.
  settings: { key: "beesk:settings-cache:v1", evictionPriority: 80 },
  // Read-only legacy project grouping migration.
  activeGrouping: { key: "beesk:active-grouping:v1", evictionPriority: 65 },
  // Task strip under the dispatcher's header: selected group and whether the full list is open.
  tasksStrip: { key: "beesk:tasks-strip:v1", evictionPriority: 92 },
  // Machine selected for port links on this device.
  portLinkHost: { key: "beesk:port-link-host:v1", evictionPriority: 75 },
} as const;

export const PLUGIN_STORAGE_KEYS = Object.values(STORAGE_KEYS)
  .sort((a, b) => a.evictionPriority - b.evictionPriority)
  .map(({ key }) => key);
