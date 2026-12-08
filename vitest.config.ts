import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** The web app's "@/" imports (apps/web/tsconfig.json paths). */
const webAlias = [{ find: /^@\//, replacement: fileURLToPath(new URL("./apps/web/src/", import.meta.url)) }];

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: webAlias },
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"],
          exclude: ["**/*.live.test.ts", "**/*.smoke.test.ts", "**/node_modules/**"],
          environment: "node",
        },
      },
      {
        // The web app's smoke test, against a running production build (CI job "web"); skipped without WEB_SMOKE_URL.
        test: {
          name: "smoke",
          include: ["apps/web/src/**/*.smoke.test.ts"],
          environment: "node",
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      {
        test: {
          name: "live",
          include: ["packages/*/src/**/*.live.test.ts"],
          environment: "node",
          testTimeout: 60_000,
        },
      },
    ],
  },
});
