// Give an idle seeded thread real-looking context usage without a provider account:
// export the thread (bb seekable zstd format), append one `thread/contextWindowUsage/updated` event, rebuild the file
// (header frame + one data frame + seek table), delete the thread, re-import. Isolated instance only (bbCli guards).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRATCH_ROOT, bbCli } from "./stand.mjs";

const zstd = (buf) => execFileSync("zstd", ["-q", "-9", "-c"], { input: buf, maxBuffer: 64 << 20 });
const unzstdFile = (file) => execFileSync("zstd", ["-dcfq", file], { maxBuffer: 64 << 20 }).toString("utf8");

export async function injectUsage(threadId, usedTokens = 900_000, windowTokens = 1_000_000) {
  const dir = join(SCRATCH_ROOT, "raw", "usage");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${threadId}.jsonl.zst`);
  await bbCli(["thread", "export", threadId, "--output", file]);
  const lines = unzstdFile(file).split("\n").filter(Boolean);
  const [headerLine, ...rest] = lines;
  const events = rest.map((l) => JSON.parse(l)).filter((r) => r.kind === "event");
  const last = events.at(-1);
  const ev = {
    kind: "event", id: "evt_e2eusage1", threadId, environmentId: last.environmentId, scopeKind: "turn", turnId: last.turnId ?? events.findLast((e) => e.turnId)?.turnId,
    providerThreadId: last.providerThreadId, sequence: last.sequence + 1, type: "thread/contextWindowUsage/updated", itemId: null,
    itemKind: null, parentToolCallId: null, createdAt: last.createdAt + 1,
    data: { providerThreadId: last.providerThreadId, contextWindowUsage: { usedTokens, modelContextWindow: windowTokens, estimated: false } },
  };
  const headerFrame = zstd(Buffer.from(`${headerLine}\n`));
  const raw = Buffer.from(`${[...rest, JSON.stringify(ev)].join("\n")}\n`);
  const frame = zstd(raw);
  const firstSeq = events[0].sequence;
  const table = {
    formatVersion: 1,
    frames: [{ compressedBytes: frame.length, firstSequence: firstSeq, lastSequence: ev.sequence, offset: headerFrame.length, rawBytes: raw.length, rows: events.length + 1, sha256: createHash("sha256").update(frame).digest("hex") }],
    headerBytes: headerFrame.length, lastSequence: ev.sequence, rawBytes: raw.length, rows: events.length + 1, threadId,
  };
  const tableBytes = Buffer.from(JSON.stringify(table));
  const trailer = Buffer.alloc(12);
  trailer.writeUInt32LE(tableBytes.length, 0);
  trailer.write("BBHSEEK1", 4, "ascii");
  const payload = Buffer.concat([tableBytes, trailer]);
  const skip = Buffer.alloc(8);
  skip.writeUInt32LE(407710302, 0);
  skip.writeUInt32LE(payload.length, 4);
  const out = join(dir, `${threadId}.patched.jsonl.zst`);
  writeFileSync(out, Buffer.concat([headerFrame, frame, skip, payload]));
  await bbCli(["thread", "delete", threadId, "--yes"], { allowFailure: true });
  for (let i = 0; ; i++) {
    try { await bbCli(["thread", "import", out]); break; }
    catch (e) { if (i > 30 || !/still being deleted|already exists/.test(String(e.message))) throw e; await new Promise((r) => setTimeout(r, 1000)); }
  }
  return (await bbCli(["thread", "context", threadId], { allowFailure: true })).stdout.trim();
}
if (process.argv[1] === new URL(import.meta.url).pathname) console.log(await injectUsage(process.argv[2]));
