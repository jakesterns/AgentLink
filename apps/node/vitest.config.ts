import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.d.ts",
      ],
      // MVP release thresholds (M86).
      // Rationale: config, identity, enrollment, capabilities, heartbeat,
      // runtimeInventory, discoveryScheduler are tested. Untested:
      // index.ts (startup orchestration), wsClient.ts, taskPoller.ts,
      // adapters/loader.ts. These floors catch coverage regressions in
      // the tested business-logic core; raise after untested modules gain tests.
      thresholds: {
        lines: 55,
        functions: 55,
        branches: 40,
        statements: 55,
      },
    },
  },
});
