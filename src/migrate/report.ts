import type { Report } from "./engine";
import { NEVER_IMPORTED } from "./spec";

const SECRETS_NOTE =
  "No secret was copied. If you use Telegram alerts or voice, enter the bot token and the OpenAI key again in Beesk settings.";
const RELOAD_NOTE = "Reload Beesk (turn the plugin off and on) so every part reads the imported data.";

const pad = (value: string | number, width: number) => String(value).padEnd(width);

/** The per-table plan or result, as the lines `bb beesk migrate` prints. */
export function formatReport(report: Report, dataDir: string): string {
  const verb = report.dryRun ? "would import" : "imported";
  const out: string[] = [`Beesk migration${report.dryRun ? " (dry run, nothing is written)" : ""} from ${dataDir}`, ""];
  const width = Math.max(10, ...report.lines.map((line) => line.name.length)) + 2;
  out.push(
    `${pad("table", width)}${pad("read", 6)}${pad("dropped", 9)}${pad("bad", 5)}${pad("kept", 6)}${pad(verb, 14)}`,
  );
  for (const line of report.lines) {
    out.push(
      `${pad(line.name, width)}${pad(line.read, 6)}${pad(line.dropped, 9)}${pad(line.malformed, 5)}${pad(line.existing, 6)}${line.imported}`,
    );
    if (line.note) out.push(`  - ${line.note}`);
  }
  out.push("");
  out.push(
    report.changes === 0
      ? "Nothing to do: Beesk already has everything the old stack has."
      : `${report.changes} ${report.changes === 1 ? "item" : "items"} ${verb}.`,
  );
  out.push(
    `dropped = rows for threads that no longer exist (${report.droppedThreads} in total); bad = rows missing a required value; kept = already in Beesk, left as they are.`,
  );
  for (const skipped of report.skipped) out.push(`Skipped: ${skipped}`);
  out.push(`Never imported: ${NEVER_IMPORTED.join("; ")}.`);
  out.push(SECRETS_NOTE);
  if (!report.dryRun && report.changes > 0) out.push(RELOAD_NOTE);
  return `${out.join("\n")}\n`;
}

export function reportJson(report: Report, dataDir: string) {
  return { ...report, dataDir, neverImported: NEVER_IMPORTED, notes: [SECRETS_NOTE] };
}
