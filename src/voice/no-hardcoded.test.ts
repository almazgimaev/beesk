import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Production files of the voice module, the settings section and the built-in notices it listens to. */
function productionFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx|css)$/.test(entry.name))
    .filter((entry) => !/\.test\.|(^|\/)test-/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));
}
const voiceFiles = productionFiles("src/voice");
const files = [...voiceFiles, "src/settings/VoiceSettings.tsx"];
const read = (file: string) => readFileSync(file, "utf8");

describe("voice is generic, English, standalone and credential-safe", () => {
  it("has files to scan", () => {
    expect(voiceFiles.length).toBeGreaterThan(10);
  });

  it("has no Cyrillic, thread id, personal path or account", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/[Ѐ-ӿ]/);
      expect(text, file).not.toMatch(/\bthr_[a-z0-9]{6,}\b/);
      expect(text, file).not.toMatch(/\/Users\/|\/home\/[a-z]/);
    }
  });

  it("never reads another product's credentials or the environment (G-10)", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/auth\.json|CODEX_HOME|OPENAI_API_KEY|\.codex|homedir|process\.env/);
      expect(text, file).not.toMatch(/node:fs|readFile|readFileSync/);
    }
  });

  it("calls no other plugin, and names none of the old plugins' identifiers (G-02, G-05)", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/callRpc|pluginId|desk-control|bb-sidebar|bb-handsfree|handsfree-desk/);
      // The old plugins' realtime channels, RPC names and toast ids.
      expect(text, file).not.toMatch(/["'`](reply-ready|call-changed|transfer-offered|desk-transfer-)/);
    }
  });

  it("reaches OpenAI from exactly one server file and opens the microphone from exactly one browser file", () => {
    const withText = (pattern: RegExp) => files.filter((file) => pattern.test(read(file)));
    expect(withText(/api\.openai\.com/)).toEqual(["src/voice/server-exchange.ts"]);
    expect(withText(/getUserMedia/)).toEqual(["src/voice/lib/call.ts"]);
    expect(withText(/RTCPeerConnection/)).toEqual(["src/voice/lib/call.ts"]);
  });

  it("binds no key itself: no raw key listener, no default shortcut, commands are real commands (G-06)", () => {
    for (const file of files) {
      const text = read(file);
      expect(text, file).not.toMatch(/addEventListener\(\s*["'`]key/);
      expect(text, file).not.toMatch(/defaultShortcut\s*[:=]/);
    }
  });

  it("keeps the old icons out: glyphs are original and no upstream code or patch is present", () => {
    const icons = read("src/voice/icons.tsx");
    expect(icons).toMatch(/Original glyphs drawn for Beesk/);
    expect(icons).not.toMatch(/ends the voice session/i);
    expect(readdirSync("src/voice", { recursive: true }).join(" ")).not.toMatch(/\.patch|microphone\.ts/);
  });

  it("stores no foreign localStorage key and no legacy log", () => {
    for (const file of files) {
      expect(read(file), file).not.toMatch(/localStorage|sessionStorage|audio-devices/);
    }
  });
});
