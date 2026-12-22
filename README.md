<p align="center">
  <img src="docs/media/poster.png" alt="Beesk: one dispatcher for all your agent work" width="100%">
</p>

Beesk is a plugin for [bb](https://getbb.app) that gives you one dispatcher for all your agent work. You talk to a single thread. It writes a clear brief for each task, hands it to the right thread and provider, keeps track of what is open, and reports back in a few lines. No more jumping between sessions: one entry point to any provider.

![Beesk: the dispatcher, its task threads and a live voice call](docs/media/hero.png)

## Features

### Dispatcher

A **Beesk** button sits in every thread header, and **Go to Beesk** (`Shift+Cmd+B`, `Shift+Ctrl+B` elsewhere) works from the command palette or the keyboard. The dispatcher remembers your open tasks and reminds you of what is still relevant. It is easy to make your own: the dispatcher's instructions are yours to edit in Settings.

![The Beesk header button and the Go to Beesk command](docs/media/dispatcher.png)

### Task shelves

Your thread list is sorted into Pinned, Active, Snoozed, Parked and Settled shelves, so what needs you now stays on top and the rest is out of the way. Inspired by [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) by Yusuf Akbulut.

![The thread list with its shelves](docs/media/shelves.png)

### Task colours

Every task gets a colour. It shows as a dot in the sidebar, as a strip along the top of the dispatcher thread, and in chat, where the dispatcher tags each reply with the colour of the task it belongs to.

![The task strip and colour-tagged briefs](docs/media/colours.png)

### Voice calls

Call the dispatcher and keep your hands free, for up to an hour (you can set up to four), for example while you cook. Say what you need, hear it assigned, and listen to the summary.

![A live call with the dispatcher](docs/media/voice.png)

### Telegram reminders

Add your bot token and pick the chat in Settings, and that is all. Reminders for threads that need you arrive in Telegram.

## Install

1. In bb, open Plugins and install **Beesk**.
2. Needs bb 0.51.0 or newer.

## Getting started

1. In Settings → Appearance, pick **Beesk** as the thread list and as the thread header title.
2. The dispatcher creates itself: Beesk starts a thread called **Beesk** in your most recently active project. To use another thread instead, open it and run **Set this thread as the dispatcher** from the command palette.
3. Voice and Telegram are opt-in. Turn them on under Settings → Beesk when you want them.

## Already using bb-sidebar?

Beesk runs alongside it. `bb beesk migrate` imports its shelves, order, icons and settings, and nothing is changed in bb-sidebar. Steps and rollback are in [docs/MIGRATION.md](docs/MIGRATION.md).

## Privacy

When Telegram and voice are off, Beesk makes no network calls. The Telegram token and the OpenAI key stay on your machine, in the plugin's private folder, readable only by your user account.

## Credits

Beesk is built on [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) by Yusuf Akbulut (MIT), which builds on [bb-plugin-t3sidebar](https://github.com/SawyerHood/bb-plugin-t3sidebar) by Sawyer Hood and Michael Yong (MIT) and takes its design cues from [T3 Code](https://github.com/pingdotgg/t3code). Thanks to all of them. Third-party notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Develop

`npm ci && npm run check` runs lint, format check, typecheck, tests, build and the package check.

## License

MIT, see [LICENSE](LICENSE).
