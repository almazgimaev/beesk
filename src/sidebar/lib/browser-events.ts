// DOM events, not persisted storage keys.
export const BROWSER_EVENTS = {
  portLinkHostChanged: "beesk:port-link-host-changed",
  threadHoverCardOpened: "beesk:thread-hover-card-opened",
  portsClosed: "beesk:ports-closed",
  snoozeCommand: "beesk:snooze-command",
  goToBeesk: "beesk:go-to-beesk",
  setDispatcher: "beesk:set-dispatcher",
} as const;
