## What you get

Beesk replaces bb's thread list with one organised into shelves: Pinned, Active, Working, Inactive, Snoozed, Parked and Settled. Snooze a thread until later, settle it when it is done, or park it without losing it. Drag rows to reorder them. Port and pull-request badges and side chats show on the rows.

Pick one thread as your **dispatcher** and a **Beesk** tab appears in every thread header. One click, or **Go to Beesk** (`Cmd+Shift+B` on macOS, `Ctrl+Shift+B` elsewhere), takes you back to it. Under the dispatcher your threads sit in Work and Personal groups, whose names you can change.

Task colours give each task thread one of eight colours: a dot under its row, a coloured `task` block in chat, and a Tasks strip under the dispatcher's header.

Unanswered dispatcher reminders show as an in-app popup. You can also have them sent to a Telegram chat, and you can talk to the dispatcher by voice.

## How it works

Beesk runs its own server and its own SQLite database inside bb. It does not call other plugins, and it can sit beside bb-sidebar. Choose Beesk in Settings → Appearance as the thread list and the header title; until you do, it draws nothing.

If you used bb-sidebar, `bb beesk migrate --from-data-dir <dir>` imports its shelves, order, icons and settings. It only reads the old data, is safe to repeat, and never imports secrets. You can go back at any time by switching the list back to bb-sidebar.

## Off by default

Telegram notifications, voice, automatic settling, automatic archiving and auto-compact are all off on a fresh install. While a feature is off it makes no network requests, no microphone access and no timers.

## Costs and requirements

- Needs bb 0.51.0 or newer.
- **Telegram** is optional. It needs a bot of your own from @BotFather. Reminder text is sent to `api.telegram.org` only while the feature is on.
- **Voice** is optional (calls up to an hour by default). It needs an OpenAI API key (paid, billed by OpenAI) and a microphone. Audio and transcripts go to OpenAI's Realtime API during a call.
- The Telegram token and the OpenAI key are kept in the plugin's private folder, readable only by your user account. Beesk reads no other tool's credentials.

## Links

Source and issues: see the repository linked from this listing

Based on [bb-sidebar](https://github.com/yusuf8834/bb-sidebar) by Yusuf Akbulut (MIT).
