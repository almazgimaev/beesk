# Moving from bb-sidebar to Beesk

Beesk runs alongside [bb-sidebar](https://github.com/yusuf8834/bb-sidebar). `bb beesk migrate` copies your state across.
It only reads bb-sidebar's data, so bb-sidebar keeps working and you can go back at any time (see Rollback).

## What is imported

| From bb-sidebar | To in Beesk |
|---|---|
| Thread lifecycle: settled, snoozed and parked threads, list order, auto-archive state and rule, title-recovery marks | The same tables in Beesk's database |
| Project icons and project colours | The same icons and colours |
| Settings | Beesk's sidebar settings, as you had them (auto-settle and auto-archive stay as you set them, off if you never turned them on) |

Secrets are never imported. Re-enter the Telegram bot token and the OpenAI key in Beesk's settings if you use those features.
Rows about threads that no longer exist are dropped, and the report counts them.

## Steps

1. **Back up (optional).** The importer never writes to bb-sidebar's files, but a copy costs nothing:
   `mkdir -p ~/beesk-backup && cp -R ~/.bb/plugins/bb-sidebar ~/beesk-backup/`.
   Your bb data directory may be elsewhere. It is the folder that holds `bb.db` and `plugins/<id>/`.
2. **Install Beesk** and let it start once. Its own database is created first, and the importer needs it.
3. **Dry run.** Nothing is written:
   `bb beesk migrate --from-data-dir ~/.bb --dry-run`
   You get one line per table: rows read, dropped (thread gone), kept (Beesk already has the row) and rows that would be
   imported. Add `--json` for a machine-readable report.
4. **Migrate.**
   `bb beesk migrate --from-data-dir ~/.bb`
   Use an absolute path. It is safe to run while bb is running.
5. **Verify.** Run the same command again: it must say `Nothing to do`. Then check `bb beesk sidebar list`, and pick
   Beesk as the thread list in Settings → Appearance.
6. **Turn bb-sidebar off** once Beesk looks right, so that you see one thread list.

## Good to know

- **Safe to repeat.** A second run changes nothing. Beesk never overwrites a row it already has, so anything you changed
  in Beesk after the first run stays.
- **A Beesk that already has settings keeps them.** Sidebar settings are imported only when Beesk has none of its own.
- **Safe while bb is running.** The importer opens bb-sidebar's database in place, read-only, and reads it in one
  transaction, so it sees a consistent snapshot even while bb-sidebar writes. Nothing is copied and nothing is written to
  the old files. If the database cannot be opened read-only (for example, because of permissions), the command stops with
  a clear error.
- **Needs a Node runtime with `node:sqlite`** (bb's own runtime has it). The plugin loads without it; only this command
  needs it.

## Rollback

Nothing in bb-sidebar was changed, so going back is:

1. Switch the thread list back to bb-sidebar (Settings → Appearance) and turn **off Beesk**.
2. Done. bb-sidebar's data is exactly as before the import. Anything you did in Beesk after importing stays in Beesk and
   is not carried back.

To start the import over, turn Beesk off, delete its plugin data (`plugins/beesk/data.db` and its key-value store) or
reinstall it, and run the steps again.
