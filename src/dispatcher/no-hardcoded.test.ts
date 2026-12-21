import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Production files of the dispatcher and notification modules plus the shipped skill. */
function productionFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|md)$/.test(entry.name))
    .filter((entry) => !/\.test\.|(^|\/)test-/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}
const dispatcherFiles = [
  ...productionFiles("src/dispatcher"),
  ...productionFiles("src/notify"),
  ...productionFiles("skills"),
];
const allSource = [...productionFiles("src"), "app.tsx", "server.ts"];
const read = (file: string) => readFileSync(file, "utf8");

describe("generic, English, standalone", () => {
  it("has files to scan", () => {
    expect(dispatcherFiles.length).toBeGreaterThan(10);
  });

  it("hardcodes no thread id, provider or model id", () => {
    for (const file of dispatcherFiles) {
      const text = read(file);
      expect(text, file).not.toMatch(/\bthr_[a-z0-9]{8,}\b/);
      expect(text, file).not.toMatch(/\bgpt-[\w.-]+/i);
      expect(text, file).not.toMatch(/\bcodex\b/i);
      expect(text, file).not.toMatch(/claude-code/i);
    }
  });

  it("has no Cyrillic in shipped sources or the skill, and no personal file names in agent text", () => {
    for (const file of [...allSource, ...productionFiles("skills")]) {
      expect(read(file), file).not.toMatch(/[Ѐ-ӿ]/);
    }
    for (const file of dispatcherFiles) expect(read(file), file).not.toMatch(/DISPATCHER\.md|TASKS\.md/);
  });

  it("calls no other plugin than BB's bundled ones (G-02)", () => {
    const forbidden = /["'`](bb-sidebar|desk-control|inbox|task-colors|handsfree|handsfree-desk)["'`]/;
    for (const file of allSource) {
      const text = read(file);
      for (const match of text.matchAll(/pluginId\s*:\s*([^,}\n]+)/g)) {
        expect(match[1], `${file}: ${match[0]}`).not.toMatch(forbidden);
      }
    }
  });

  it("reads no foreign credentials and makes no network call of its own", () => {
    // The opt-in Telegram client is the one module allowed to reach the network; it is off by default (telegram.test.ts).
    const telegramClient = "src/notify/telegram-api.ts";
    for (const file of dispatcherFiles.filter((name) => name !== telegramClient)) {
      const text = read(file);
      expect(text, file).not.toMatch(/auth\.json|CODEX_HOME|OPENAI_API_KEY|api\.openai\.com|api\.telegram\.org/);
      expect(text, file).not.toMatch(/\bfetch\(|XMLHttpRequest|node:https?"/);
    }
    const client = read(telegramClient);
    expect(client).not.toMatch(/auth\.json|CODEX_HOME|OPENAI_API_KEY|api\.openai\.com|XMLHttpRequest|node:https?"/);
  });
});
