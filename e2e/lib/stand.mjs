// Shared paths/env/state for the isolated BB stand. Every mutating entry point goes through `bbCli()` or `assertIsolated()`.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertIsolated } from "./isolation-check.mjs";

export const E2E_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const REPO = resolve(E2E_DIR, "..");
export const SCRATCH_ROOT = join(REPO, ".e2e-scratch");
export const INSTANCE = join(SCRATCH_ROOT, "instance");
export const STATE_FILE = join(SCRATCH_ROOT, "state.json");
export const APP_DIR =
  process.env.BEESK_E2E_APP_DIR ?? "/Applications/bb.app/Contents/Resources/app.asar.unpacked/node_modules/bb-app";
export const BB_BIN = join(APP_DIR, "host-daemon/dist/bb");

export const paths = () => ({
  data: join(INSTANCE, "data"),
  home: join(INSTANCE, "home"),
  tmp: join(INSTANCE, "tmp"),
  logs: join(INSTANCE, "logs"),
  artifacts: join(SCRATCH_ROOT, "artifacts"),
  bin: join(INSTANCE, "bin"),
});

export function readState() {
  return existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : null;
}
export function writeState(state) {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}
export function clearState() {
  rmSync(STATE_FILE, { force: true });
}

export const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer();
    s.on("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** Sanitized environment: only PATH + scratch-scoped variables. No inherited BB_* (tokens, thread ids, working URL). */
export function buildEnv(state) {
  const p = paths();
  const home = p.home;
  return {
    // scratch bin first: `node` shim (Electron runtime, node>=22.15) + `bb` shim, so agent sessions inside the stand can run `bb ...`
    PATH: `${p.bin}:${process.env.PATH}`,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_STATE_HOME: join(home, ".local/state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    TMPDIR: p.tmp,
    BB_DATA_DIR: p.data,
    BB_SERVER_URL: `http://127.0.0.1:${state.port}`,
    BB_SERVER_PORT: String(state.port),
    BB_HOST_DAEMON_PORT: String(state.hostPort),
    BB_TELEMETRY: "false",
    BB_MARKETPLACE_URL: `http://127.0.0.1:${state.marketplacePort}/marketplace.json`,
  };
}

const ELECTRON = process.env.BEESK_E2E_NODE ?? "/Applications/bb.app/Contents/MacOS/bb";
/** Scratch bin dir: `node` -> bb.app Electron as node, `bb` -> bundled CLI run through that node. Idempotent. */
export function ensureShims() {
  const { bin } = paths();
  mkdirSync(bin, { recursive: true });
  const node = ELECTRON.endsWith("/MacOS/bb") ? `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${ELECTRON}" "$@"\n` : `#!/bin/sh\nexec "${ELECTRON}" "$@"\n`;
  writeFileSync(join(bin, "node"), node, { mode: 0o755 });
  writeFileSync(join(bin, "bb"), `#!/bin/sh\nexec "${join(bin, "node")}" "${BB_BIN}" "$@"\n`, { mode: 0o755 });
}

export function ensureDirs() {
  const p = paths();
  ensureShims();
  for (const d of [
    p.data,
    p.home,
    p.tmp,
    p.logs,
    p.artifacts,
    join(p.home, ".config"),
    join(p.home, ".codex"),
    join(p.home, ".claude"),
    join(p.home, ".cache"),
    join(p.home, ".local/share"),
    join(p.home, ".local/state"),
  ])
    mkdirSync(d, { recursive: true });
}

export function requireRunning() {
  const state = readState();
  if (!state) throw new Error("Isolated BB is not started. Run: node e2e/start.mjs");
  return state;
}

/** Run the BB CLI against the ISOLATED instance only. Guard runs before every call. */
export function bbCli(args, { allowFailure = false, timeoutMs = 180_000, cwd = INSTANCE } = {}) {
  const state = requireRunning();
  const env = buildEnv(state);
  assertIsolated(env, { scratchRoot: SCRATCH_ROOT });
  return run(BB_BIN, args, { env, cwd, allowFailure, timeoutMs });
}

export function run(cmd, args, { env, cwd, allowFailure = false, timeoutMs = 120_000 } = {}) {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`Timed out: ${cmd} ${args.join(" ")}`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !allowFailure) fail(new Error(`${cmd} ${args.join(" ")} -> ${code}\n${stdout}\n${stderr}`));
      else ok({ code, stdout, stderr });
    });
  });
}

export { realpathSync, homedir };
