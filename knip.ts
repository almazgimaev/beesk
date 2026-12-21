import type { KnipConfig } from "knip";

// The SDK loads these peer dependencies even without direct source imports.
const sdkPeerDependencies = ["hono", "better-sqlite3"];

const config: KnipConfig = {
  entry: [
    "app.tsx",
    "server.ts",
    "src/sidebar/server.ts",
    "src/sidebar/ports-host.ts",
    "src/sidebar/test-setup.ts",
    "scripts/**/*.mjs",
  ],
  project: ["app.tsx", "server.ts", "src/**/*.{ts,tsx}", "scripts/**/*.mjs"],
  ignoreDependencies: sdkPeerDependencies,
  // npm's typescript -> @typescript/typescript6 alias provides tsc; Knip misses that binary.
  ignoreBinaries: ["tsc"],
};

export default config;
