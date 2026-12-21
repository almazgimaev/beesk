import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** Test helper: put secrets in the store file as an already-migrated install would have them. */
export async function seedSecrets(bb: Pick<BbPluginApi, "storage">, values: Record<string, string>) {
  const dir = bb.storage.experimental_directory();
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "secrets.json"), JSON.stringify(values));
  await bb.storage.kv.set("secrets.migrated", true);
}
