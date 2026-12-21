# Beesk architecture

Design rules the code follows. Change them deliberately.

## Shape
- One plugin at the repo root. npm name `bb-plugin-beesk`, plugin id `beesk`, display name "Beesk". Version line starts at 0.1.0.
- Codebase base: upstream bb-sidebar (MIT, © Michael Yong, Yusuf Akbulut) as shipped inside the current Beesk fork. Keep LICENSE copyright lines, add a Beesk line, keep THIRD_PARTY_NOTICES (t3sidebar, worktree-ports, T3 Code).
- No proxy. Beesk runs the full sidebar server itself (own SQLite in its own plugin data dir, own migrations).
- Module layout (server and app each import from these, no cross-module reach-ins):
  - `src/sidebar/*` — thread list, lifecycle (snooze/settle/park/pin/parent), auto-archive, side chats, ports, PR badges. (upstream code)
  - `src/dispatcher/*` — dispatcher selection, header tab, task groups, rotation + context thresholds, reminder queue, transfer, agent instructions, Go to Beesk. (port of desk-control + Beesk front)
  - `src/tasks/*` — task colors and statuses, ```task fence renderer, row dots, header strip. (port of task-colors)
  - `src/notify/*` — notification fan-out: in-app popup (always available), desktop via bundled push-notifications if present, Telegram opt-in.
  - `src/voice/*` — Handsfree opt-in.
  - `src/settings/*` — one settings schema + settings section UI.

## Rules
- Runtime deps: none on third-party or sibling plugins. Only BB built-ins / bundled plugins (`bb--git`, `bb--github-pr-status`, `side-chat`, push-notifications), each guarded: missing or erroring → feature hidden, nothing throws.
- Namespacing: CLI `bb beesk <group> <cmd>` (`sidebar`, `dispatcher`, `tasks`, `notify`, `voice`, `migrate`). Command ids, realtime channels, localStorage keys prefixed `beesk.`/`beesk:`. Table names may stay (DB file is per plugin).
- Slots: draw only when Beesk is the selected provider of an exclusive slot. No global listeners outside registered commands.
- Hotkeys: registered via `commands` only (no raw keydown). Defaults: only "Go to Beesk"; the chord was picked to avoid clashes (avoid plain Alt+letter on macOS: types characters). Everything else unbound by default, rebindable.
- Dispatcher identity: chosen by the user (command "Set as dispatcher" / settings), never hardcoded. Rotation provider/model default to the current dispatcher's. Agent instructions are English, generic, editable; no references to DISPATCHER.md/TASKS.md unless the user configures a workspace file.
- Groups: user-defined labels (default "Work"/"Personal"), no project-name matching heuristics.
- Off means off: Telegram, voice, auto-compact, auto-settle, auto-archive default off. A disabled feature registers no timers, makes no network calls, attaches no listeners, and its RPC handlers return `disabled`. Composer/nav surfaces for voice render null when off.
- Credentials: Telegram bot token and OpenAI API key are server-side secret settings entered by the user. Never read `~/.codex/auth.json`, `$CODEX_HOME`, or other products' credentials.
- UI and all public text English.
- Migration: explicit `bb beesk migrate --from-data-dir <dir> [--dry-run]`, idempotent, runs after Beesk's own migrations, never imports secrets/reminders/voice logs. Old plugins stay installed until the user removes them; rollback = disable Beesk, re-enable old stack (their data untouched).

## Out of scope
- Rust/native rewrites unless a measured bottleneck needs it.
- i18n framework (English only; strings centralised to allow it later).
