# Changelog

## [0.1.0] - Unreleased

First Beesk release line. Beesk is a standalone plugin built on [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) 0.3.18 (upstream base commit `b5cb2e3`, MIT).

### Added

- Runs the whole thread-list server itself: its own SQLite database and migrations, no calls to another plugin.
- Beesk thread list with the upstream shelves (Pinned, Active, Working, Inactive, Snoozed, Parked, Settled), snooze and lifecycle commands in the command palette, and the upstream settings page.
- Dispatcher tab in the thread header, "Go to Beesk" command (default `Mod+Shift+B`), and Work and Personal task groups under the dispatcher. The dispatcher is chosen by the user (`bb beesk dispatcher set`, or the command "Set this thread as the dispatcher") and group names are user-defined.
- Task colours: an eight-colour palette (Sky, Teal, Sage, Mustard, Apricot, Peony, Lavender, Graphite), a coloured dot under task rows in the sidebar, a coloured ```` ```task ```` block renderer, and a Tasks strip under the dispatcher's header with a group switch. Palette commands "Tasks: toggle full list", "Tasks: switch group" and "Tasks: show …" have no default shortcut. CLI `bb beesk tasks list|assign|release|forget|reset`.
- Optional Telegram notifications for unanswered reminders: off by default, bot token kept as a server-side secret, quiet hours that wrap midnight, and a setup helper (verify token, find chat, send test) in settings. No request leaves the machine while it is off.
- `bb beesk sidebar …` CLI (list, snooze, unsnooze, settle, park, resume, pin, parent) and `bb beesk dispatcher …` CLI (set, clear, show, task-group).
- Voice (optional, off by default): talk to the dispatcher by voice over OpenAI Realtime. A composer call button and two commands without default shortcuts, an OpenAI API key kept as a server-side secret, settings for model, voice and transcription language (default `en`), replies and transfer offers read aloud. Section **Voice** in Settings → Beesk.
- `bb beesk migrate --from-data-dir <dir> [--dry-run] [--json]` imports state from the old bb-sidebar, desk-control and task-colors plugins (read-only on the old data, safe to repeat). See `docs/MIGRATION.md`.

- First-run setup: when the Beesk list is shown and there is no dispatcher, or the stored one was deleted or archived, Beesk creates a thread titled "Beesk" in the most recently active project and makes it the dispatcher. An explicit clear (`dispatcher clear`, Clear in settings) turns this off until a dispatcher is chosen again. `bb beesk migrate` replaces this auto-created dispatcher with the old one.

### Changed

- Settings → Beesk: Telegram and Voice are each one guided card (switch, secret key with inline Verify, chat detect, test, options). Send test stays locked until the token is verified and a chat is chosen, and failures say which step failed (no chat, blocked bot, chat not found, network). Dispatcher and Dispatcher control are one section and come first; reminders sit with Telegram under Notifications; rare options sit under Advanced; dependent fields are disabled while their switch is off. Beesk declares no host settings, so the host's Configuration block has nothing of ours: the bot token and the OpenAI key are entered only in their cards and kept in a private server-side file in the plugin directory (mode 0600, never sent to the browser), and every other Telegram and Voice setting lives in the plugin's own store. Values from earlier builds (host settings) are copied there once and unset.

- Choosing a dispatcher (palette command, RPC, `bb beesk dispatcher set`, migration) now pins the thread if it is not pinned. Clearing the dispatcher does not unpin it.

- Automatic settling and automatic archiving are off on a fresh install, including when data already exists at first start.
- Command ids, realtime channels, RPC tags and browser storage keys are prefixed `beesk`.
