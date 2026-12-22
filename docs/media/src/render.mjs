#!/usr/bin/env node
// Renders docs/media/src/poster.html to docs/media/poster.png (2400x1200) with headless Chromium.
//   node docs/media/src/render.mjs [path-to-chrome]
// Default browser: the Chromium that Playwright caches (~/Library/Caches/ms-playwright on macOS, ~/.cache/ms-playwright on Linux).
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
function findChrome() {
  if (process.argv[2]) return process.argv[2];
  for (const base of [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")]) {
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const rel of [
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        "chrome-linux/chrome",
      ]) {
        const p = join(base, d, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  throw new Error("No Chromium found; pass the path to a Chrome binary as the first argument.");
}

const out = resolve(here, "../poster.png");
const r = spawnSync(
  findChrome(),
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--force-device-scale-factor=2",
    "--window-size=1200,600",
    "--virtual-time-budget=6000",
    `--screenshot=${out}`,
    `file://${join(here, "poster.html")}`,
  ],
  { stdio: "inherit" },
);
process.exit(r.status ?? 1);
