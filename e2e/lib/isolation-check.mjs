// Pure isolation assertions. Throws on any sign the env could reach the user's working BB.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";

/** Ports of the user's working BB that must never be used. */
export const FORBIDDEN_PORTS = new Set([38886, 38887]);
const ALLOWED_BB_KEYS = new Set([
  "BB_DATA_DIR",
  "BB_SERVER_URL",
  "BB_SERVER_PORT",
  "BB_HOST_DAEMON_PORT",
  "BB_TELEMETRY",
  "BB_MARKETPLACE_URL",
]);

function inside(child, parent) {
  const rel = relative(realOrSelf(parent), realOrSelf(child));
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep));
}
function realOrSelf(p) {
  // realpath of the deepest existing ancestor + remainder, so not-yet-created dirs still resolve through symlinks.
  let cur = p,
    rest = "";
  while (!existsSync(cur)) {
    const i = cur.lastIndexOf(sep);
    if (i <= 0) return p;
    rest = cur.slice(i) + rest;
    cur = cur.slice(0, i);
  }
  return realpathSync(cur) + rest;
}

function workingPorts() {
  const ports = new Set(FORBIDDEN_PORTS);
  for (const [k, v] of Object.entries(process.env)) {
    // Inherited coordinates of whatever BB launched us: always forbidden.
    if (/^BB_(SERVER|HOST_DAEMON)_PORT$/.test(k)) ports.add(Number(v));
    if (k === "BB_SERVER_URL" && v) ports.add(Number(new URL(v).port || 80));
  }
  try {
    const rt = JSON.parse(readFileSync(join(homedir(), ".bb/bb-app-runtime.json"), "utf8"));
    if (rt.serverUrl) ports.add(Number(new URL(rt.serverUrl).port || 80));
  } catch {
    /* working runtime file absent/unreadable: static ports still apply */
  }
  return ports;
}

export function assertIsolated(env, { scratchRoot }) {
  const fail = (m) => {
    throw new Error(`ISOLATION CHECK FAILED: ${m}`);
  };
  if (!scratchRoot) fail("scratchRoot missing");
  const realBb = join(homedir(), ".bb");
  const data = env.BB_DATA_DIR;
  if (!data) fail("BB_DATA_DIR not set");
  if (!inside(data, scratchRoot)) fail(`BB_DATA_DIR ${data} is outside scratch ${scratchRoot}`);
  if (inside(data, realBb) || inside(realBb, data)) fail("BB_DATA_DIR overlaps the working ~/.bb");
  for (const key of ["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "TMPDIR", "XDG_CONFIG_HOME"]) {
    if (!env[key]) fail(`${key} not set (would fall back to the real home)`);
    if (!inside(env[key], scratchRoot)) fail(`${key}=${env[key]} is outside scratch`);
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith("BB_") && !ALLOWED_BB_KEYS.has(key))
      fail(`unexpected inherited ${key} (could carry working-instance tokens/URLs)`);
  }
  const bad = workingPorts();
  const url = (() => {
    try {
      return new URL(env.BB_SERVER_URL);
    } catch {
      return null;
    }
  })();
  if (!url) fail("BB_SERVER_URL missing/invalid");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    fail(`BB_SERVER_URL host ${url.hostname} is not loopback`);
  const urlPort = Number(url.port || 80);
  const serverPort = Number(env.BB_SERVER_PORT);
  const hostPort = Number(env.BB_HOST_DAEMON_PORT);
  if (!serverPort || !hostPort) fail("BB_SERVER_PORT / BB_HOST_DAEMON_PORT not set");
  if (urlPort !== serverPort) fail(`BB_SERVER_URL port ${urlPort} != BB_SERVER_PORT ${serverPort}`);
  if (serverPort === hostPort) fail("server and host-daemon ports are equal");
  for (const [name, port] of [
    ["BB_SERVER_URL", urlPort],
    ["BB_SERVER_PORT", serverPort],
    ["BB_HOST_DAEMON_PORT", hostPort],
  ]) {
    if (bad.has(port)) fail(`${name} uses working-instance port ${port}`);
  }
  if (env.BB_MARKETPLACE_URL) {
    const m = new URL(env.BB_MARKETPLACE_URL);
    if (!["127.0.0.1", "localhost"].includes(m.hostname)) fail("BB_MARKETPLACE_URL must be loopback");
  }
  return { dataDir: data, serverUrl: env.BB_SERVER_URL, serverPort, hostPort, forbidden: [...bad] };
}
