import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Coverage (active when --coverage flag is passed via `vitest run --coverage`).
    // Provider: v8 — Node's native V8 coverage, zero instrumentation overhead.
    // Thresholds: utils is a small, well-tested module; 80% is achievable and meaningful.
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/**/*.d.ts"],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 70,
        statements: 80,
      },
    },
  },
});
