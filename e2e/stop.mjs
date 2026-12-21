#!/usr/bin/env node
// Stop ONLY the processes recorded in state.json (server process group + marketplace stub). Leaves data on disk.
import { clearState, readState } from "./lib/stand.mjs";
import { setTimeout as delay } from "node:timers/promises";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const kill = (pid, sig) => {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, sig);
    } catch {
      /* gone */
    }
  }
};

export async function stopStand() {
  const s = readState();
  if (!s) {
    console.log("nothing to stop (no state.json)");
    return;
  }
  const pids = [s.pid, s.marketplacePid].filter(Boolean);
  for (const pid of pids) kill(pid, "SIGTERM");
  for (let i = 0; i < 20 && pids.some(alive); i++) await delay(250);
  for (const pid of pids.filter(alive)) kill(pid, "SIGKILL");
  await delay(300);
  const left = pids.filter(alive);
  clearState();
  console.log(left.length ? `WARNING still alive: ${left.join(",")}` : `stopped: pids ${pids.join(",")}`);
  if (left.length) process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) await stopStand();
