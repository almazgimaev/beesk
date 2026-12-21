#!/usr/bin/env node
// Fresh clean profile: stop, delete the instance dir (data/home/logs), nothing else. Only touches .e2e-scratch/instance.
import { rmSync, realpathSync, existsSync } from "node:fs";
import { INSTANCE, SCRATCH_ROOT } from "./lib/stand.mjs";
import { stopStand } from "./stop.mjs";

await stopStand();
if (!existsSync(INSTANCE)) {
  console.log("instance already clean");
  process.exit(0);
}
const real = realpathSync(INSTANCE);
if (!real.startsWith(realpathSync(SCRATCH_ROOT) + "/") || !real.endsWith("/instance"))
  throw new Error(`refusing to delete ${real}`);
rmSync(INSTANCE, { recursive: true, force: true });
console.log(`reset: removed ${INSTANCE}`);
