import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Target } from "./engine";
import type { Row, TableSpec } from "./spec";

type Db = ReturnType<BbPluginApi["storage"]["database"]>;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Beesk's own database and kv, as the importer's write side. Only table names from `TABLES` reach SQL. */
export function createTarget(db: Db, kv: BbPluginApi["storage"]["kv"]): Target {
  return {
    keys(spec: TableSpec) {
      const rows = db.prepare(`SELECT ${quote(spec.key)} AS k FROM ${quote(spec.to)}`).all() as Array<{ k: unknown }>;
      return new Set(rows.map((row) => String(row.k)));
    },
    insert(spec: TableSpec, rows: Row[]) {
      const columns = Object.keys(spec.columns);
      const statement = db.prepare(
        `INSERT OR IGNORE INTO ${quote(spec.to)} (${columns.map(quote).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      );
      let changes = 0;
      for (const row of rows) changes += Number(statement.run(...columns.map((column) => row[column] ?? null)).changes);
      return changes;
    },
    settingsJson() {
      const row = db.prepare(`SELECT settings_json FROM sidebar_settings WHERE id = 1`).get() as
        | { settings_json: string | null }
        | undefined;
      return row?.settings_json ?? null;
    },
    setSettingsJson(json: string) {
      // The sidebar migrations seed the one settings row (id 1); only its JSON column is ever read or written.
      return Number(db.prepare(`UPDATE sidebar_settings SET settings_json = ? WHERE id = 1`).run(json).changes);
    },
    dispatcherThread() {
      const row = db.prepare(`SELECT thread_id FROM beesk_dispatcher WHERE id = 1`).get() as
        | { thread_id: string | null }
        | undefined;
      return row?.thread_id ?? null;
    },
    routeNotice() {
      const row = db.prepare(`SELECT notice FROM beesk_route WHERE id = 1`).get() as { notice: string } | undefined;
      return row?.notice ?? null;
    },
    setRouteNotice(notice: string) {
      return Number(
        db.prepare(`UPDATE beesk_route SET notice = ? WHERE id = 1 AND notice = 'none'`).run(notice).changes,
      );
    },
    kvGet: (key: string) => kv.get(key),
    atomically(work: () => void) {
      db.transaction(work)();
    },
  };
}
