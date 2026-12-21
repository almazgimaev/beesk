#!/usr/bin/env node
// Start the isolated BB (server + host daemon) detached. State in .e2e-scratch/state.json.
import { spawn } from "node:child_process";
import { closeSync, openSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  APP_DIR,
  BB_BIN,
  INSTANCE,
  SCRATCH_ROOT,
  buildEnv,
  bbCli,
  ensureDirs,
  freePort,
  paths,
  readState,
  writeState,
} from "./lib/stand.mjs";
import { assertIsolated, FORBIDDEN_PORTS } from "./lib/isolation-check.mjs";
import { createScratchKeychain } from "./lib/keychain.mjs";
import { createIsolationGuard } from "./lib/guard.mjs";
import { homedir } from "node:os";

// bb-app needs node >= 22.15 (module.registerHooks). Reuse the Electron runtime bundled in bb.app as node.
const NODE = process.env.BEESK_E2E_NODE ?? "/Applications/bb.app/Contents/MacOS/bb";
const NODE_ENV = NODE.endsWith("/MacOS/bb") ? { ELECTRON_RUN_AS_NODE: "1" } : {};

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function main() {
  const existing = readState();
  if (existing && alive(existing.pid)) {
    console.log(`already running: http://127.0.0.1:${existing.port} (pid ${existing.pid})`);
    return;
  }
  if (!existsSync(join(APP_DIR, "dist/bb-app.js"))) throw new Error(`bb-app not found at ${APP_DIR}`);
  ensureDirs();
  const pick = async (taken) => {
    for (;;) {
      const p = await freePort();
      if (!FORBIDDEN_PORTS.has(p) && !taken.includes(p)) return p;
    }
  };
  const port = await pick([]);
  const hostPort = await pick([port]);
  const marketplacePort = await pick([port, hostPort]);
  const state = {
    port,
    hostPort,
    marketplacePort,
    pid: null,
    marketplacePid: null,
    startedAt: new Date().toISOString(),
  };
  const env = buildEnv(state);
  assertIsolated(env, { scratchRoot: SCRATCH_ROOT }); // ISOLATION GATE (before anything is spawned)
  const p = paths();

  await createScratchKeychain({ ...env }, INSTANCE);
  const out = openSync(join(p.logs, "server.log"), "a");
  const mk = spawn(process.execPath, [join(import.meta.dirname, "lib/marketplace-stub.mjs"), String(marketplacePort)], {
    detached: true,
    stdio: "ignore",
    env,
  });
  mk.unref();
  state.marketplacePid = mk.pid;
  const app = spawn(
    NODE,
    [
      join(APP_DIR, "dist/bb-app.js"),
      "--bundled",
      "--data-dir",
      p.data,
      "--server-port",
      String(port),
      "--host-daemon-port",
      String(hostPort),
    ],
    {
      cwd: INSTANCE,
      env: { ...env, ...NODE_ENV },
      detached: true,
      stdio: ["ignore", out, out],
    },
  );
  app.unref();
  closeSync(out);
  state.pid = app.pid;
  writeState(state);

  const url = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    try {
      ready = (await fetch(url)).status === 200;
    } catch {
      /* not yet */
    }
    if (!ready) {
      if (!alive(app.pid)) throw new Error(`server exited early; see ${join(p.logs, "server.log")}`);
      await delay(500);
    }
  }
  if (!ready) throw new Error("server never became ready");
  console.log(`READY: ${url} (pid ${app.pid}); host-daemon ${hostPort}; data ${p.data}`);

  // Process-level guard: scratch HOME on every child, no real-home files open, no outside TCP.
  if (!process.argv.includes("--no-guard")) {
    try {
      await createIsolationGuard(app.pid, join(SCRATCH_ROOT), env, join(p.logs, "isolation.jsonl"), homedir())("ready");
    } catch (e) {
      console.error(`GUARD FAILED: ${e.message}`);
      await (await import("./stop.mjs")).stopStand();
      process.exit(1);
    }
  }
  await bbCli(["provider", "disable", "pi"], { allowFailure: true });
  await bbCli(["settings", "general", "onboardingCompletedAt", new Date().toISOString()], { allowFailure: true });
  console.log("provider pi disabled; onboarding marked complete (isolated instance only)");
}
if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
void BB_BIN;
