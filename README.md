# Beesk

<img src="icons/beesk.svg" alt="" width="48" align="right">

A calmer thread list for [bb](https://getbb.app). Snooze, settle and park threads, keep one **dispatcher** thread a click away, colour your tasks, and, if you want, get reminders on Telegram or talk to the dispatcher by voice.

![The Beesk thread list](docs/screenshots/01-sidebar.png)

## Features

### A shelved thread list
Pinned, Active, Working, Inactive, Snoozed, Parked and Settled shelves, drag ordering, side chats, port and PR badges, and per-project colours.

### Dispatcher
Pick one thread as your dispatcher. A **Beesk** tab in every thread header and the **Go to Beesk** command (`Cmd+Shift+B`, rebindable) take you there. Its child threads sit under it in **Work** and **Personal** groups. Beesk commands are in the command palette.

![Dispatcher tab and Beesk commands in the command palette](docs/screenshots/02-dispatcher-palette.png)

### Task colours
Eight colours mark task threads: a dot in the list, a strip under the dispatcher's header, and coloured ` ```task ` blocks in chat.

![Coloured tasks under the dispatcher](docs/screenshots/03-tasks.png)

### Snooze, settle, park
Right-click a thread (or use the palette) to snooze it until later, settle it when it is done, or park it for another day. Automatic settling and archiving are available and off by default.

![Thread row actions](docs/screenshots/04-thread-actions.png)

### Voice (optional)
Talk to the dispatcher over OpenAI Realtime. Adds a call button to the composer and two palette commands. Needs your own OpenAI API key.

![Voice settings](docs/screenshots/05-voice.png)

### Notifications (optional)
A popup tells you when a thread needs you. Telegram is an opt-in extra with quiet hours.

![In-app popup](docs/screenshots/06-notifications-popup.png)
![Telegram settings](docs/screenshots/07-telegram.png)

### Settings
One page for the dispatcher, layout, thread behaviour, notifications and voice.

![Beesk settings](docs/screenshots/08-settings.png)

## Install

1. In bb, open Plugins and install **Beesk**. (Until it is listed, install it from a tagged release of this repository.)
2. Needs bb 0.51.0 or newer.

## Setup

1. In Settings → Appearance, pick **Beesk** as the thread list and as the thread header title. Beesk draws nothing until you do.
2. On a clean install Beesk creates a thread titled **Beesk** in your most recently active project and makes it your dispatcher. To use another thread, open it and run **Set this thread as the dispatcher** from the command palette (`Cmd+Shift+P`), or `bb beesk dispatcher set <thread-id>`. Clearing the dispatcher (Settings, or `bb beesk dispatcher clear`) stops the automatic creation.
3. Optional: Settings → Beesk → **Notifications → Telegram** and **Voice**. Both are off until you turn them on.

Beesk's commands and shortcut work only while Beesk is the selected thread list. On Windows and Linux in a browser, `Ctrl+Shift+B` also toggles the bookmarks bar; rebind Go to Beesk if that bothers you.

**Telegram.** Create a bot with @BotFather, paste its token, press **Verify**, send the bot a message, then **Detect chat** and **Send test**. Use a bot no other app reads. **Voice.** Turn it on, paste an OpenAI API key and press **Verify**; bind the two voice commands in Settings → Keyboard if you want shortcuts.

## Privacy

Off means off: with Telegram, voice, auto-settle, auto-archive and auto-compact off (the defaults), Beesk starts no timers or listeners, makes no network requests and never opens the microphone.

| When | What is sent | To where |
|---|---|---|
| Telegram on, a reminder is unanswered, or you press Verify, Detect chat or Send test | The reminder text or a test message, using your bot token | `api.telegram.org` |
| Voice on, during a call | Microphone audio, transcript and the dispatcher's spoken replies, using your OpenAI key | OpenAI Realtime API |

Beesk keeps its data in its own SQLite database in the plugin's data directory. The bot token and the OpenAI key are stored locally in a `secrets.json` file (mode 0600 in a 0700 folder), read only by Beesk's server and never sent to the browser. Beesk reads no other plugin's or product's credentials, and sends no analytics.

## Coming from older plugins

If you used bb-sidebar, desk-control and task-colors, `bb beesk migrate --from-data-dir <dir>` imports their state without changing it; secrets are never imported. Steps and rollback: [docs/MIGRATION.md](docs/MIGRATION.md). Beesk also works beside bb-sidebar; the list shown is the one you pick in Settings → Appearance.

## CLI

```
bb beesk sidebar list|snooze|unsnooze|settle|park|resume|pin|parent
bb beesk dispatcher set|clear|show|task-group
bb beesk tasks list|assign|release|forget|reset
bb beesk migrate --from-data-dir <dir> [--dry-run] [--json]
```

Run any command with `--help`.

## Migrating from the old stack

If you used bb-sidebar, desk-control and task-colors, `bb beesk migrate --from-data-dir <dir>` imports their state without changing it. Secrets, queued reminders and voice logs are never imported. See [docs/MIGRATION.md](docs/MIGRATION.md) for the steps and the rollback.

Rollback: switch the thread list back to the old plugin, turn Beesk off and turn the old plugins on. Their data was never touched.

## Uninstall

1. In Settings → Appearance, switch the thread list and header title back to bb's default or another plugin.
2. Disable and remove Beesk in Plugins. bb's own thread list renders again; no timers or subscriptions remain.
3. Beesk's database stays in its plugin data directory until you delete that folder.

## Develop

```
npm ci && npm run check
```

`npm run check` runs lint, format check, knip, typecheck, tests, build and the app-bundle check. `npm run check:package` packs the plugin and fails if the tarball holds a home path, a thread id, Cyrillic text, agent config folders, credential files or a patch file.

## Credits

Beesk is built on [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) by Yusuf Akbulut (MIT), which itself builds on [bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar) by Sawyer Hood / Michael Yong (MIT) and takes its design cues from [T3 Code](https://github.com/pingdotgg/t3code). Thanks to all of them. Details and the other third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

MIT, see [LICENSE](LICENSE).
