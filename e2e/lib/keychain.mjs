// Adapted from yusuf8834/bb-sidebar scripts/e2e/keychain.mjs (MIT License, (c) yusuf8834).
import { execFile } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { scratchHome } from "./guard.mjs";

/** Scratch login keychain inside the isolated HOME, so BB secrets never touch the real keychain. */
export async function createScratchKeychain(env, instanceDir) {
  if (process.platform !== "darwin") return null;
  scratchHome(env.HOME, instanceDir);
  const keychains = join(env.HOME, "Library/Keychains");
  mkdirSync(keychains, { recursive: true });
  mkdirSync(join(env.HOME, "Library/Preferences"), { recursive: true });
  const keychain = join(keychains, "beesk-e2e.keychain-db");
  if (existsSync(keychain)) return realpathSync(keychain);
  const security = (args) => promisify(execFile)("/usr/bin/security", args, { env, timeout: 10_000 });
  await security(["create-keychain", "-p", "", keychain]);
  await security(["unlock-keychain", "-p", "", keychain]);
  await security(["set-keychain-settings", keychain]);
  symlinkSync("beesk-e2e.keychain-db", join(keychains, "login.keychain-db"));
  await security(["list-keychains", "-d", "user", "-s", keychain]);
  await security(["default-keychain", "-d", "user", "-s", keychain]);
  const canonical = realpathSync(keychain);
  for (const args of [["default-keychain"], ["list-keychains", "-d", "user"], ["login-keychain"]]) {
    const { stdout } = await security(args);
    if (stdout.trim() !== `"${canonical}"`) throw new Error(`Scratch ${args[0]} did not resolve to ${canonical}`);
  }
  return canonical;
}
