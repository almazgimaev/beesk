# Moving from bb-sidebar, desk-control and task-colors to Beesk

`bb beesk migrate` copies your state from the old plugins into Beesk. It only reads the old data, so the old stack keeps
working and you can go back at any time (see Rollback).

## What is imported

| From | To in Beesk |
|---|---|
| bb-sidebar: thread lifecycle (settled, snoozed, parked), list order, auto-archive state and rule, project icons, project colours, title-recovery marks | the same tables in Beesk's database |
| bb-sidebar: settings (`settings_json`) | Beesk sidebar settings, as you had them (auto-settle and auto-archive stay as you set them, off if you never turned them on) |
| desk-control: the dispatcher thread, its pending transfer offer, its earlier chats, Work/Personal groups, auto-compact cooldowns | the dispatcher choice, route, lineage, groups and cooldowns |
| task-colors: each thread's colour and the released colours (read from bb's own database, `bb.db`) | the same colour on the same thread |

Never imported: queued reminders, buffered speech, an unfinished transfer, handsfree voice logs, and every secret.
Re-enter the Telegram bot token and the OpenAI key in Beesk settings if you use those features.

Not migrated, set up again in Beesk: inbox notification settings, handsfree configuration, and browser-side view state
(collapsed groups, the tasks strip).

Rows about threads that no longer exist are dropped, and the report counts them.

## Steps

1. **Back up.** Copy the bb data dir (or at least `bb.db` and the old plugin folders) to a safe place, for example
   `mkdir -p ~/beesk-backup/plugins && cp ~/.bb/bb.db* ~/beesk-backup/ && cp -R ~/.bb/plugins/bb-sidebar ~/.bb/plugins/desk-control ~/beesk-backup/plugins/`.
   (Your bb data dir may be elsewhere; it is the one that holds `bb.db` and `plugins/<id>/data.db`.) Copy a database
   together with its `-wal` file. This is a precaution only: the importer never writes to the old files.
2. **Install Beesk** and let it start once. Its own database is created and migrated first; the importer needs that.
   Do not switch the thread list to Beesk yet.
3. **Task colours need no export.** task-colors keeps its data in bb's key-value store, which lives in `bb.db`
   (table `plugin_kv`). The importer reads only the two `task-colors` rows there (`assignments` and `archive`) and no
   other plugin's rows. Keep `bb.db` in the data dir you pass in step 5. Fallbacks, if you have no `bb.db`: a file
   `plugins/task-colors/kv.json` in the shape `{ "assignments": { ... }, "archive": { ... } }`, or
   `--task-colors <file>`, which also overrides `bb.db`. The file may be the bare map that `bb task-colors list --json`
   prints (current colours only). Without any of them the colours are skipped, with a note.
4. **Dry run.** Nothing is written:
   `bb beesk migrate --from-data-dir ~/.bb --dry-run`
   You get one line per table: rows read, dropped (thread gone), bad (a required value is missing), kept (Beesk already has
   the row) and rows that would be imported. Add `--json` for a machine-readable report.
5. **Migrate.**
   `bb beesk migrate --from-data-dir ~/.bb`
   It is safe to run while bb is running (see below), so point it at your live data dir.
   Use an absolute path. The data dir is the folder that holds `bb.db` and `plugins/<id>/...`; the `plugins` folder
   itself also works (`bb.db` is then looked up one level above it).
6. **Verify.** Run the same command again: it must say `Nothing to do`. Then check:
   `bb beesk dispatcher status`, `bb beesk tasks list`, `bb beesk sidebar list`. Reload Beesk (turn the plugin off and on)
   and pick Beesk as the thread list in Settings, Appearance.
7. **Re-enter secrets** if you use Telegram alerts or voice (Beesk settings).
8. **Disable the old plugins** (bb-sidebar, desk-control, task-colors, handsfree-desk) once Beesk looks right; until you have
   verified, they can stay installed. While
   task-colors is enabled next to Beesk you see two colour dots and two task strips. Disable it after importing.

## Good to know

- **Safe to repeat.** A second run changes nothing. Beesk never overwrites a row it already has, so anything you changed
  in Beesk after the first run stays.
- **A Beesk that already has settings keeps them.** Sidebar settings are imported only when Beesk has none of its own.
  If Beesk already has a different dispatcher that you chose, the old dispatcher, its lineage, groups and offer are not imported.
- **The auto-created "Beesk" thread is replaced.** On a clean install Beesk creates a dispatcher thread titled "Beesk" the
  first time its list is shown (and again if that thread is deleted or archived, unless you cleared the dispatcher yourself). `bb beesk migrate` replaces that placeholder with the old dispatcher (and its lineage,
  groups and offer). Archive the "Beesk" thread afterwards. A dispatcher you set yourself is never replaced.
- **An archived or deleted old dispatcher** is not chosen; the report says so. Choose one in Beesk
  (`bb beesk dispatcher set <thread>`). Old groups and lineage are imported only for the old dispatcher itself.
- **Groups of threads that are no longer active dispatcher children are dropped on the next start.** Beesk prunes
  its task groups at startup and when the dispatcher changes, so an imported group for a thread that is no longer a
  child of the dispatcher disappears. This is by design.
- **Missing plugins are fine.** A plugin you never had is skipped with a note.
- **Safe while bb is running.** The importer opens each old database in place, read-only (SQLite's read-only flag, normal
  write-ahead-log mode), and reads it in one transaction, so it sees a consistent snapshot even while the old plugins write.
  Nothing is copied and nothing is written to the old files; the only thing SQLite may add is an empty `-shm` index file
  next to a WAL database. Only the two `task-colors` rows of `bb.db` are read, never another plugin's. If a database cannot be
  opened read-only (for example, permissions), the command stops with a clear error. Each source gets an integrity check; a
  failure is reported as a note and the rows are read as found.
- **Needs a Node runtime with `node:sqlite`** (bb's own runtime has it). The plugin loads without it; only this command needs it.

## Rollback

Nothing in the old stack was changed, so going back is:

1. Switch the thread list back to the old bb-sidebar (Settings, Appearance) and turn **off Beesk**.
2. Turn the old plugins **on** again: bb-sidebar, desk-control, task-colors, handsfree-desk.
3. Done. Their data is exactly as before the import. Anything you did in Beesk after importing (new snoozes, new colours)
   stays in Beesk and is not carried back.

To start the import over, turn Beesk off, delete its plugin data (`plugins/beesk/data.db` and its key-value store) or
reinstall it, and run the steps again. Because the importer never overwrites, a re-run on top of an existing Beesk database
only adds what is missing.
