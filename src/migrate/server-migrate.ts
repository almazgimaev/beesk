import { isAbsolute } from "node:path";
import { PluginCliError, cliCommand } from "@get-bb/plugin-sdk";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DISPATCHER_TAG } from "../dispatcher/groups";
import {
  INBOX_ORDER_TAG,
  LIFECYCLE_TAG,
  PROJECTS_TAG,
  PROJECT_COLORS_TAG,
  SIDEBAR_SETTINGS_TAG,
} from "../sidebar/rpc-tags";
import { KV_ARCHIVE, KV_ASSIGNMENTS, TASKS_TAG } from "../tasks/palette";
import { type ImportPorts, type Report, runImport } from "./engine";
import { formatReport, reportJson } from "./report";
import { SourceError, readSources } from "./server-source";
import { createTarget } from "./server-target";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

const LOOKUP_BATCH = 200;

/** Which of `ids` bb still has. Archived threads count; deleted and unknown ones are left out by bb. */
async function lookupThreads(
  bb: BbPluginApi,
  ids: readonly string[],
): Promise<Map<string, { archived: boolean; parent: string | null }>> {
  const wanted = new Set(ids);
  const found = new Map<string, { archived: boolean; parent: string | null }>();
  const batches: Array<readonly string[]> = [];
  for (let at = 0; at < ids.length; at += LOOKUP_BATCH) batches.push(ids.slice(at, at + LOOKUP_BATCH));
  // The archive filter is explicit both ways: bb's default for it is not part of the contract.
  const pages = await Promise.all(
    batches.flatMap((threadIds) =>
      [false, true].map((archived) =>
        bb.sdk.threads.list({ threadIds: [...threadIds], archived, includeHidden: true, limit: LOOKUP_BATCH }),
      ),
    ),
  );
  for (const rows of pages) {
    for (const row of rows) {
      if (wanted.has(row.id)) {
        found.set(row.id, {
          archived: row.archivedAt !== null && row.archivedAt !== undefined,
          parent: row.parentThreadId ?? null,
        });
      }
    }
  }
  return found;
}

interface MigrateHooks {
  /** Choose the dispatcher through the dispatcher module, which owns the in-memory copy. */
  applyDispatcher: ImportPorts["applyDispatcher"];
  /** Merge into the task colour kv inside the task store's queue. */
  importColors: ImportPorts["updateColors"];
}

interface MigrateInput {
  dataDir: string;
  dryRun: boolean;
  taskColorsFile?: string;
}

/** `bb beesk migrate`: import the old bb-sidebar, desk-control and task-colors state. Read-only on the old data. */
export function createMigrateServer(bb: BbPluginApi, db: Db, hooks: MigrateHooks) {
  let running = false;

  async function migrate(input: MigrateInput): Promise<Report> {
    if (running) throw new SourceError("A migration is already running");
    running = true;
    try {
      const pack = await readSources({ dataDir: input.dataDir, taskColorsFile: input.taskColorsFile });
      const ports: ImportPorts = {
        target: createTarget(db, bb.storage.kv),
        threads: (ids) => lookupThreads(bb, ids),
        applyDispatcher: hooks.applyDispatcher,
        updateColors: hooks.importColors,
        kv: { assignments: KV_ASSIGNMENTS, archive: KV_ARCHIVE },
      };
      const report = await runImport(pack, ports, input.dryRun);
      if (!input.dryRun && report.changes > 0) {
        bb.rpc.experimental_invalidate([
          LIFECYCLE_TAG,
          INBOX_ORDER_TAG,
          SIDEBAR_SETTINGS_TAG,
          PROJECT_COLORS_TAG,
          PROJECTS_TAG,
          DISPATCHER_TAG,
          TASKS_TAG,
        ]);
      }
      return report;
    } finally {
      running = false;
    }
  }

  const cliCommands = {
    migrate: cliCommand({
      summary: "Import state from the old bb-sidebar, desk-control and task-colors plugins (they are never changed)",
      options: {
        "from-data-dir": {
          type: "string",
          required: true,
          placeholder: "dir",
          description: "Absolute path of the old bb data dir (it holds plugins/<id>/data.db)",
        },
        "dry-run": { type: "boolean", description: "Print what would be imported and write nothing" },
        "task-colors": {
          type: "string",
          placeholder: "file",
          description: "task-colors export (JSON) to use instead of reading the colours from bb.db",
        },
        json: { type: "boolean", description: "Emit the report as JSON" },
      },
      async run({ options }) {
        const dataDir = String(options["from-data-dir"]);
        const taskColors = options["task-colors"] === undefined ? undefined : String(options["task-colors"]);
        for (const path of [dataDir, ...(taskColors ? [taskColors] : [])]) {
          if (!isAbsolute(path)) {
            throw new PluginCliError(`Use an absolute path: ${path}`, { code: "invalid_value" });
          }
        }
        let report: Report;
        try {
          report = await migrate({ dataDir, dryRun: options["dry-run"] === true, taskColorsFile: taskColors });
        } catch (error) {
          if (error instanceof SourceError) throw new PluginCliError(error.message, { code: "migration_failed" });
          throw error;
        }
        return {
          exitCode: 0,
          stdout: options.json ? `${JSON.stringify(reportJson(report, dataDir))}\n` : formatReport(report, dataDir),
        };
      },
    }),
  };

  return { cliCommands, migrate };
}
