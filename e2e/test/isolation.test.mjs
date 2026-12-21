import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertIsolated } from "../lib/isolation-check.mjs";

const root = mkdtempSync(join(tmpdir(), "beesk-iso-test-"));
const good = () => ({
  PATH: "/usr/bin",
  HOME: join(root, "home"),
  CODEX_HOME: join(root, "home/.codex"),
  CLAUDE_CONFIG_DIR: join(root, "home/.claude"),
  XDG_CONFIG_HOME: join(root, "home/.config"),
  TMPDIR: join(root, "tmp"),
  BB_DATA_DIR: join(root, "data"),
  BB_SERVER_URL: "http://127.0.0.1:48886",
  BB_SERVER_PORT: "48886",
  BB_HOST_DAEMON_PORT: "48887",
  BB_TELEMETRY: "false",
});
const bad = (patch, re) => assert.throws(() => assertIsolated({ ...good(), ...patch }, { scratchRoot: root }), re);

test("good env passes", () => assert.doesNotThrow(() => assertIsolated(good(), { scratchRoot: root })));
test("rejects real ~/.bb data dir", () => bad({ BB_DATA_DIR: join(homedir(), ".bb") }, /outside scratch/));
test("rejects data dir outside scratch", () => bad({ BB_DATA_DIR: tmpdir() }, /outside scratch/));
test("rejects symlink escape out of scratch", () => {
  mkdirSync(join(root, "x"), { recursive: true });
  symlinkSync(homedir(), join(root, "esc"));
  bad({ BB_DATA_DIR: join(root, "esc/.bb") }, /outside scratch|overlaps/);
});
test("rejects working ports 38886 / 38887", () => {
  bad({ BB_SERVER_URL: "http://127.0.0.1:38886", BB_SERVER_PORT: "38886" }, /working-instance port/);
  bad({ BB_HOST_DAEMON_PORT: "38887" }, /working-instance port/);
});
test("rejects non-loopback URL and url/port mismatch", () => {
  bad({ BB_SERVER_URL: "http://example.com:48886" }, /not loopback/);
  bad({ BB_SERVER_URL: "http://127.0.0.1:48990" }, /!= BB_SERVER_PORT/);
});
test("rejects inherited BB_* tokens / thread ids", () => {
  bad({ BB_ACCOUNT_POOL_PARENT_TOKEN: "x" }, /unexpected inherited/);
  bad({ BB_THREAD_ID: "thr_x" }, /unexpected inherited/);
});
test("rejects missing/real HOME", () => {
  bad({ HOME: homedir() }, /HOME=.*outside scratch/);
  bad({ HOME: undefined }, /HOME not set/);
});
test("cleanup", () => rmSync(root, { recursive: true, force: true }));
