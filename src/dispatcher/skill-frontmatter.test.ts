import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const skillsDir = join(__dirname, "..", "..", "skills");

// bb rejects a skill whose frontmatter is not valid YAML; an unquoted scalar
// containing ": " is the usual way to break it.
describe("skill frontmatter", () => {
  for (const dir of readdirSync(skillsDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    it(`${dir.name}/SKILL.md frontmatter is safe YAML`, () => {
      const text = readFileSync(join(skillsDir, dir.name, "SKILL.md"), "utf8");
      const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
      expect(block).toBeDefined();
      const fields = new Map<string, string>();
      for (const line of (block ?? "").split("\n")) {
        const at = line.indexOf(": ");
        expect(at).toBeGreaterThan(0);
        const value = line.slice(at + 2);
        const quoted = /^"(?:[^"\\]|\\.)*"$/.test(value);
        if (!quoted) expect(value).not.toMatch(/: |#/);
        fields.set(line.slice(0, at), value);
      }
      expect(fields.get("name")).toBe(dir.name);
      expect(fields.get("description")?.length ?? 0).toBeGreaterThan(20);
    });
  }
});
