# Isolated BB test stand

Separate BB server + host daemon for installs/E2E of Beesk. Never touches the working BB
(`~/.bb`, `http://127.0.0.1:38886`, host-daemon `38887`).
Isolation harness adapted from yusuf8834/bb-sidebar `scripts/e2e` (MIT).

## Layout (all under `<repo>/.e2e-scratch/`, gitignored)
- `instance/data` = `BB_DATA_DIR`; `instance/home` = scratch `HOME` (+ scratch keychain, `.codex`, `.claude`); `instance/logs`
- `state.json` — pids and random free ports (server / host-daemon / marketplace stub)
- `artifacts/` — screenshots, plugin-list snapshots

## Commands (run from `e2e/`; Node ≥ 22)
| Command | What |
|---|---|
| `node isolation-check.mjs` | Assert env is isolated (data dir in scratch, ports ≠ 38886/38887, no inherited `BB_*` tokens, loopback only). Exit 1 otherwise. `npm test` = unit tests of the check |
| `node start.mjs` | Start the isolated BB detached; prints URL. Also runs the process-level guard (no real-home files, no outside TCP) |
| `node stop.mjs` | Stop only pids from `state.json`; data kept |
| `node reset.mjs` | Stop + delete `instance/` = fresh clean profile |
| `node install-plugin.mjs <path\|git:URL>` | `bb plugin install … --yes` into the isolated instance |
| `node seed-profile.mjs clean\|with-bb-sidebar\|migration [--threads N]` | Profile variants. `with-bb-sidebar` installs `git:https://github.com/yusuf8834/bb-sidebar.git` (isolated only). `migration` = placeholder until an anonymized fixture is provided in `e2e/profiles/migration/` |
| `node snapshot-working.mjs <file>` | READ-ONLY normalized `bb plugin list` of the working BB (for before/after diffs) |

Every mutating path (`start`, `bbCli()` used by install/seed/…) calls `assertIsolated()` first and builds a sanitized env
(PATH + scratch vars only; inherited `BB_*` stripped). To run any `bb` command on the isolated instance use
`bbCli([...])` from `lib/stand.mjs` — never bare `bb` from your shell (it targets the working BB).

## Notes
- bb-app requires Node ≥ 22.15 (`module.registerHooks`); `start.mjs` uses the Electron runtime in `/Applications/bb.app` as node (`ELECTRON_RUN_AS_NODE=1`). Override: `BEESK_E2E_NODE`, `BEESK_E2E_APP_DIR`.
- Inside Claude's Bash sandbox, `start` needs the sandbox off (scratch keychain via `security`, listening ports, `ps`/`lsof`), as do plugin installs (npm).
- `bb plugin new <name>` writes `./bb-plugin-<name>` (runs npm install); then `node install-plugin.mjs ./bb-plugin-<name>`.

## Headless UI + screenshots (DPR 2)
Browser automation lives in the working BB's plugin, but is only pointed at the isolated URL:
```sh
URL=http://127.0.0.1:$(node -e 'console.log(require("./../.e2e-scratch/state.json").port)')
bb browser-automation open --backend local --headless --machine <host-id> --json     # -> session id
bb browser-automation run <sid> --script "const p=await browser.getPage('main'); await p.setViewport({width:1280,height:800,deviceScaleFactor:2}); await p.goto('$URL/'); await new Promise(r=>setTimeout(r,4000)); await p.snapshot()" --json
bb browser-automation screenshot <sid> --page main --json    # JPEG path in session tmp (≤960px bounded); copy before close
bb browser-automation close <sid> --json
```
Plugin pages: navigate to the isolated UI and open the plugin from the sidebar (take a snapshot for refs).

## Seeding threads without provider accounts
See thread-seeding section in the C2 report: `seed-profile.mjs <p> --threads N` uses `bb thread spawn --send-at 7d --environment <repo>`
(scheduled send: no model request; no login). Verified: threads created in the isolated instance with no provider account.

## Teardown
`node stop.mjs` (processes) / `node reset.mjs` (processes + data). Check: `ps -axo command | grep e2e-scratch` is empty.
