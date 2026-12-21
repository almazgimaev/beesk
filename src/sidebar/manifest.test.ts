import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  bb: { host?: string; server: string; app: string };
  files: string[];
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

it("declares bb.host for the one host entry, and every declared entry exists", () => {
  const hostEntries = sources(join(ROOT, "src"))
    .filter((path) => /experimental_defineHostEntry\(/.test(readFileSync(path, "utf8")))
    .map((path) => `./${path.slice(ROOT.length + 1)}`);
  expect(hostEntries).toEqual(["./src/sidebar/ports-host.ts"]);
  expect(manifest.bb.host).toBe(hostEntries[0]);
  for (const entry of [manifest.bb.server, manifest.bb.app, manifest.bb.host!]) {
    expect(existsSync(join(ROOT, entry)), entry).toBe(true);
  }
});

it("ships the host entry: `files` covers src and does not exclude it", () => {
  expect(manifest.files).toContain("src");
  const excluded = manifest.files.filter((pattern) => pattern.startsWith("!"));
  // Exclusions are tests, fixtures, test helpers and source maps only.
  expect(excluded).toEqual(["!src/**/fixtures", "!src/**/*.test.*", "!src/**/test-*", "!dist/**/*.map"]);
  expect("ports-host.ts").not.toMatch(/\.test\.|^test-/);
});
