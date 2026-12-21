import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const appTests = ["src/sidebar/ThreadInbox.*.test.tsx", "src/sidebar/ProjectFavicon.test.tsx"];
const common = {
  silent: "passed-only" as const,
  testTimeout: 30_000,
  setupFiles: ["./src/sidebar/test-setup.ts"],
};

export default defineConfig({
  resolve: {
    // Load the real SVG data through leaf exports instead of the full barrel.
    alias: [
      {
        find: /^@hugeicons\/core-free-icons$/,
        replacement: fileURLToPath(new URL("./src/sidebar/test-icon-data.ts", import.meta.url)),
      },
    ],
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          ...common,
          name: "app",
          environment: "jsdom",
          include: appTests,
          isolate: true,
          setupFiles: [...common.setupFiles, "./src/sidebar/test-app-setup.ts"],
        },
      },
      {
        extends: true,
        test: {
          ...common,
          name: "isolated",
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: ["node_modules/**", ...appTests],
        },
      },
    ],
  },
});
