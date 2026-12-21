import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']/gm;

function resolveLocal(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  }
  return null;
}

describe("server entry", () => {
  it("never imports node:sqlite statically, so the plugin loads on a runtime without it", () => {
    const seen = new Set<string>();
    const offenders: string[] = [];
    const queue = [join(ROOT, "server.ts")];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(STATIC_IMPORT)) {
        const specifier = match[1] as string;
        if (specifier === "node:sqlite" || specifier === "sqlite") offenders.push(`${file}: ${specifier}`);
        if (specifier.startsWith(".")) {
          const next = resolveLocal(file, specifier);
          if (next) queue.push(next);
        }
      }
    }
    expect([...seen].some((file) => file.endsWith("server-source.ts"))).toBe(true);
    expect(offenders).toEqual([]);
  });
});
