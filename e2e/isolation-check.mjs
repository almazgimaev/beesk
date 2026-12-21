#!/usr/bin/env node
// CLI: assert that the env the stand would use is isolated. Exit 1 otherwise.
//   node isolation-check.mjs            -> checks the env built from state.json (or planned defaults)
//   node isolation-check.mjs --ambient  -> also reports whether the CURRENT shell env is unsafe (informational)
import { buildEnv, readState, SCRATCH_ROOT, ensureDirs } from "./lib/stand.mjs";
import { assertIsolated } from "./lib/isolation-check.mjs";

const state = readState() ?? { port: 48886, hostPort: 48887, marketplacePort: 48888 };
try {
  const r = assertIsolated(buildEnv(state), { scratchRoot: SCRATCH_ROOT });
  console.log(
    `ISOLATION OK: ${r.serverUrl}; host-daemon ${r.hostPort}; data ${r.dataDir}; forbidden ports ${r.forbidden.join(",")}`,
  );
  if (process.argv.includes("--ambient")) {
    const leaked = Object.keys(process.env).filter((k) => k.startsWith("BB_"));
    console.log(
      `ambient shell has ${leaked.length} BB_* vars (stripped before any child process): ${leaked.join(", ")}`,
    );
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
void ensureDirs;
