# Performance report

Measured on the isolated E2E stand, branch `i1-core` @ 5f2eab1. No fixes here, only numbers and the bottlenecks they show.

## Method

- **Script:** `e2e/perf.mjs` (re-runnable: `node e2e/perf.mjs [--counts 20,200,1000] [--runs 5] [--idle-secs 120] [--only beesk|baseline]`). Raw results: `.e2e-scratch/artifacts/perf-*.json` (the first run is kept as `perf-beesk-run1.json`; the 200/1000 interaction numbers below are from the second run, which fixed the thread-switch metric and the request counter).
- **Machine:** Apple M1, 8 cores, 16 GB, Node 22.13.1, bb 0.51.0, headless Chrome driven by `bb browser-automation` (viewport 1280x800, DPR 2).
- **Data:** idle threads (no provider account, no model turns) seeded through `bb thread spawn` + `stop`: 20 / 200 / 1000. The thread list the page receives is capped by bb (about 195 to 200 at 200, 990 to 1000 at 1000).
- **Variants:** *Beesk* = Beesk selected as the list and header provider, one dispatcher with 5 children and 3 task colours. *bb-sidebar* = upstream bb-sidebar alone (no Beesk installed), same thread counts. Each variant runs on its own fresh stand.
- **Runs:** 5 per metric, median and p95 (p95 of 5 samples is the worst sample, read it as "worst seen").
- **Timings** are taken inside the page (`performance.now()`, `requestAnimationFrame` polling) so browser-automation latency is not included, except where noted.
- **Idle samples:** 120 s each at 200 threads, `ps` RSS and CPU-time delta over the window. The Beesk server code runs inside the bb server process, so "server" is the whole bb server (not only Beesk); "plugin worker" is the plugin's own host worker. The renderer is the headless Chrome renderer(s) that show the page, so it also includes bb itself.
- **Fake credentials only.** Idle phase (c) turns Telegram and voice on with fake credentials and no call. Telegram buttons are never pressed.

## Results

### Startup (median / p95, ms)

| Threads | Plugin load: Beesk | Plugin load: bb-sidebar | First list render: Beesk | First list render: bb-sidebar |
|---|---|---|---|---|
| 20 | 926 / 1126 | 244 / 389 | 215 / 1018 | 273 / 662 |
| 200 | 1345 / 1641 | 246 / 284 | 1015 / 2049 | 850 / 1501 |
| 1000 | 1994 / 2170 | 298 / 308 | 5688 / 10443 | 5959 / 7554 |

*Plugin load* = from `bb plugin enable` until the `loaded version` log line (includes the CLI call and, for Beesk, a frontend rebuild, see B1). *First list render* = page load until the first thread row is in the DOM.

### Interactions (median / p95, ms)

| Action | 200: Beesk | 200: bb-sidebar | 1000: Beesk | 1000: bb-sidebar |
|---|---|---|---|---|
| Click row to route change + composer (+ Beesk header tab) | 1.7 / 2.2 | 1.3 / 1.9 | 9.4 / 10.2 | 4.9 / 8.8 |
| Open command palette (Meta+Shift+P) | 354 / 397 | 365 / 391 | 4028 / 7412 | 1185 / 1454 |
| Type "Beesk" / "sidebar" until a matching item is listed | 275 / 280 | 284 / 298 | 2563 / 6025 | 756 / 1161 |
| Expand child group | 6.9 / 16.9 | n/a | 156 / 434 | n/a |
| Open Tasks group menu | 5.2 / 16.8 | n/a | 252 / 3481 | n/a |

The "type until listed" row includes the automation's keystroke delay (about 250 ms for 5 letters). bb-sidebar has no child groups or tasks strip.

### Idle (200 threads, 120 s; RSS MB / CPU %)

| Variant | bb server | Plugin worker | Renderer | Chrome other |
|---|---|---|---|---|
| Beesk (a) list selected, no dispatcher, Telegram/voice off | 143 / 0.0 | 71 / 0.0 | 790 / 5.8 | 666 / 2.4 |
| Beesk (b) dispatcher chosen | 143 / 0.0 | 73 / 0.0 | 960 / 8.1 | 673 / 0.3 |
| Beesk (c) dispatcher + Telegram + voice on (fake), no call | 143 / 0.0 | 72 / 0.0 | 987 / 8.2 | 674 / 0.2 |
| bb-sidebar alone | 191 / 0.0 | 84 / 0.0 | 754 / 3.1 | 657 / 1.9 |

### Requests on list render

Counted in the page (every `fetch` and WebSocket `send`), after the count stopped growing.

| Threads | Beesk RPCs (fetch + subscribe) | bb-sidebar RPCs | `push-notifications` per-row subscriptions (core, both variants) |
|---|---|---|---|
| 20 | 15 | 12 | 15 / 20 |
| 200 | 14 | 12 | 195 / 200 |
| 1000 | 11 distinct methods, once each (first 160 kB of the log) | 9 distinct, once each | one per row, continuous churn |

Beesk's own call count is flat in the number of threads. There is no per-row Beesk RPC: `TaskTitleDot` reads from a list-level store, so it adds none at 1000 threads. The per-row traffic is bb's own `push-notifications` plugin (`threadNotifications.keyed`), identical with either list.

### Bundle sizes (`dist/`)

| File | Raw | Gzip |
|---|---|---|
| `app.js` | 350.8 kB | 111.1 kB |
| `server.js` | 477.2 kB | 145.6 kB |
| `host.js` | 246.2 kB | 73.9 kB |
| `app.css` | 169.8 kB | 16.3 kB |

## Beesk vs bb-sidebar

- Same at 200 threads for everything a user does: row switch (about 1.5 ms), palette open (about 355 ms), list render (1.0 s vs 0.85 s).
- Beesk loads slower (see B1) and is heavier in the browser as the list grows (B2, B3).
- Memory: Beesk's bb server and plugin worker are smaller than bb-sidebar's in this stand (143 vs 191 MB, 71 vs 84 MB). The renderer is larger with Beesk (790 to 987 vs 754 MB).
- CPU: server and plugin worker are idle (0.0%) in every state, including Telegram and voice enabled but unused. The renderer is the only noticeable consumer.

## Bottlenecks and flags

Thresholds from the brief: interaction over 100 ms, startup over 1 s, idle CPU over 1%, per-row queries.

| # | Flag | Evidence | Note |
|---|---|---|---|
| B1 | **Plugin load over 1 s and grows with threads** | 0.93 s at 20, 1.35 s at 200, 1.99 s at 1000 threads vs a flat 0.25 to 0.3 s for bb-sidebar | The plugin log shows `rebuilding frontend bundle (plugin source is newer than dist/app.js)` on every enable of the path-installed copy; a marketplace install ships `dist/` and would not rebuild. The part that scales with thread count is not isolated yet (database backfill or first-time reads are candidates). Needs a re-measure on a packaged install. |
| B2 | **Palette open at 1000 threads** | Beesk 4.0 s median (worst 7.4 s) vs bb-sidebar 1.2 s; at 200 threads both about 355 ms | Over 100 ms for both at 1000, but Beesk is 3.4x slower. Run 1 gave 2.5 s for Beesk, so the spread is large. Likely main-thread contention from 990 mounted rows (both lists render every row, no windowing). |
| B3 | **Group expand and Tasks menu at 1000 threads** | expand 156 ms (worst 434), menu 252 ms (worst 3.5 s) vs 7 ms and 5 ms at 200 | Same cause as B2: the main thread is busy with the full list. Under 20 ms at 200 threads. |
| B4 | **First list render over 1 s at 200 and 1000 threads** | Beesk 1.0 s / 5.7 s; bb-sidebar 0.85 s / 6.0 s | Same order as upstream: a cost of rendering every row, not a Beesk-only cost. |
| B5 | **Renderer idle CPU above 1%** | Beesk 5.8% (no dispatcher), 8.1% (dispatcher), 8.2% (Telegram + voice); bb-sidebar 3.1% | The bb-sidebar baseline is already above 1% in headless Chrome. Beesk adds 2.7 points, and 2.3 more once a dispatcher is chosen (the offer/overview polling or animations were not isolated). Enabling Telegram and voice adds nothing. Renderer RSS also grows 790 to 960 MB when a dispatcher is chosen. |
| OK | Per-row queries | No Beesk RPC per row; Beesk's RPC count is constant (14 to 15) from 20 to 1000 threads | `TaskTitleDot` does not call the server. |
| OK | Server and plugin worker idle CPU | 0.0% in all four states | Telegram and voice enabled-but-idle cost nothing measurable. |

## Limits of these numbers

- One machine, one run of 5 per metric; p95 of 5 is just the worst sample.
- Headless Chrome with DPR 2; real desktop bb will differ in absolute values.
- Idle phases were run at 200 threads only (first full run). At 1000 threads the page was not sampled for CPU.
- Seeding is done with idle threads that have no history; real threads carry messages and a longer lifecycle.
- The Beesk and bb-sidebar stands are separate fresh stands, so the bb server RSS difference includes other per-stand noise (not attributed to either plugin).
- At 1000 threads the request log was cut at 160 kB by the browser-automation return limit; distinct-method counts come from the retained part.

## Noisy numbers

Treat these as noisy (run-to-run spread above 2x between the two full runs, or a worst sample far above the median): first list render at 1000 threads (p95 7.5 to 10.4 s), palette open and type-to-list at 1000 threads (Beesk 2.5 s in run 1, 4.0 s in run 2), Tasks menu at 1000 threads (median 252 ms, worst 3.5 s), and the 20-thread first-render p95. The machine was also used for other work during the runs. Medians at 20 and 200 threads were stable (spread under 15%).

## After optimisation (I7b)

Same isolated stand, same scripts. Causes were found with a CPU profile, a React commit counter (devtools hook, counts rendered fibers per commit) and a Chrome trace, then each fix was A/B tested against the unfixed build on the same stand. Base = `c7bd31a`.

### Causes and fixes

| # | Cause (evidence) | Fix |
|---|---|---|
| B1 | **Not Beesk code.** A path install is treated as stale when any file under the plugin directory is newer than `dist/app.js`, and bb then rebuilds the frontend (esbuild plus a Tailwind scan of the whole directory) on every enable. The harness installed from the repo, and the stand's own data (`.e2e-scratch`, 43,876 files at 1000 threads) sits inside it, so the scan grew with the thread count. Load 0.88 s at 200 and 1.41 s at 1000 threads with the rebuild line in the log; 0.26 to 0.28 s at both from a clean copy with a prebuilt `dist/` (what a marketplace install ships). | `e2e/perf.mjs` installs from a clean copy outside the repo. No plugin change needed. |
| B5 | **Whole-list re-render on a timer.** `RateLimitsProvider` refreshes every 30 s and on realtime pings, and stored a fresh `rows` object each time even when the answer was identical. Every row reads that context, so each refresh re-rendered all rows: 585 row renders in 45 s at 200 threads, 2985 in 25 s at 1000 (about 2 s of CPU per pass, then a V8 major GC on a 340 MB heap). Per-row cost included building `Intl.DateTimeFormat` objects (35 µs each, 4 to 5 per row per render, 0.9 µs cached). | `keepIfSameRows` keeps the previous object when the answer is equal (unit tested). Snooze formatters are built once per locale and zone. |
| B2/B3 | **Style recalculation of every mounted row.** Opening bb's palette (or any dialog) invalidates styles document-wide; with 995 mounted rows that is 294 ms of style work of a 410 ms open. The tasks menu paid the same. It is not an `isAvailable` callback or a store: the Beesk commands are O(1) (a mounted counter) and a trace shows no JS in the open. | Rows of lists with 100 or more rows get `content-visibility: auto` (with a remembered 75 px size), so off-screen rows skip style, layout and paint. A row being dragged opts out so its shadow is not clipped. |

### Before and after, 1000 threads (median of 3 runs before, 5 after)

| Metric | Before | After | bb-sidebar (same stand) |
|---|---|---|---|
| Palette open | 410 ms (401 to 430), style 294 ms | **112 ms** (109 to 138), style 31 ms | 439 ms (worst 1239) |
| Tasks menu open | 68 ms (9 to 114) | **5 ms** (4.6 to 6.6) | n/a |
| Group expand | 15.7 ms (worst 102) | 14.8 ms (worst 94) | n/a |
| Renderer CPU, first 45 s after load | 15.3% | **7.9%** | 15.7% |
| Renderer CPU, steady (75 s after load, 8 x 5 s) | not measured, periodic re-render continues | **0.0%** | n/a |
| Row re-renders in 25 s idle | 2985 | **0** | n/a |
| Page JS heap | 340 MB | 340 MB | 345 MB |
| Plugin load | 1.41 s (in-repo install) | **0.27 s** | 0.25 to 0.30 s |

### Before and after, 200 threads

A/B of the two builds on one stand, three alternating repetitions, identical numbers each time (45 s window starting 15 s after page load, renderer CPU summed over the stand's renderer processes):

| Metric | Before | After |
|---|---|---|
| React commits | 6 | 2 |
| Row renders | 585 (3 full-list passes) | 195 (1 pass) |
| Renderer CPU | 5.3% | **2.9%** |

The remaining pass is the sidebar settings switching from the saved copy to the server's answer once after load.

`e2e/perf.mjs --counts 200 --runs 5 --idle-secs 60` on the fixed build: plugin load 233 ms (p95 285), palette open 311 ms (354), group expand 8.5 ms (6.9), Tasks menu 4.2 ms (5.2), thread switch 1.7 ms. Its idle phases read 5.9 / 2.7 / 7.5% renderer CPU for (a) / (b) / (c) against 5.8 / 8.1 / 8.2% before. Those windows start 5 s after load and contain the one-off post-load GC, so they swing too much to show the difference; use the A/B above.

### Not fixed, and why

- **Renderer RSS +200 MB with a dispatcher (790 to 960 MB).** The page JS heap is the same with and without a dispatcher (89.2 and 89.1 MB at 200 threads, forced GC), so it is allocator and GC headroom, not retained data. After the fix the three states read 602 / 683 / 656 MB.
- **Post-load GC burst.** At 1000 threads the page holds 340 MB and about 156,000 event listeners (bb-sidebar: 345 MB), so V8 runs a few major GCs (a 45 s trace shows 2.3 s of background marking) in the first minute after load. Idle CPU is 0.0% after that. Shrinking it means fewer mounted rows (windowing), which changes behaviour and is not a one-line fix.
- **Palette open still 112 ms at 1000 threads.** The remaining 65 ms of script is bb's palette itself, not Beesk.
- **First expand of a child group, about 95 ms once per page load** (cold code, later clicks 15 ms).
- **First list render at 1000 threads (B4).** Cost of mounting every row, same order as upstream; windowing is the real fix and is out of scope here.
- The window `error` seen in the first run (ResizeObserver loop in the tasks strip fit measurer) did not reproduce here: `window.__errs` was empty in every profiled session of the list page, and the Tasks-menu runs on the dispatcher chat (strip mounted) showed no slowdown. Nothing was changed for it.
- `npm run check:package` fails on the three PNGs in `docs/screenshots/` because the clean-package scan decodes binary files as text and matches a Cyrillic range. It fails the same way on `c7bd31a` and is not touched here.
