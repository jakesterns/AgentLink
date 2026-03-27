import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  test: {
    // Default environment for pure TypeScript unit tests.
    // Component tests override this per-file with @vitest-environment jsdom.
    environment: "node",
    // Include both .ts and .tsx test files so component integration tests are picked up.
    include: ["src/**/*.test.{ts,tsx}"],
    // Global setup: extends vitest expect with @testing-library/jest-dom matchers
    // (toBeInTheDocument, toHaveTextContent, etc.) for component test files.
    setupFiles: ["./src/test/setup.ts"],
    // Coverage configuration (active when --coverage flag is passed, e.g. `vitest run --coverage`).
    // Provider: v8 — uses Node's native V8 coverage, zero instrumentation overhead.
    // Reporters: text (terminal summary) + json-summary (machine-readable artifact for CI).
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      // Measure only source files — exclude tests, the setup shim, and type declarations.
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/*.test.{ts,tsx}",
        "src/test/**",
        "src/**/*.d.ts",
      ],
      // MVP release thresholds (M84).
      // Rationale: lib/ files (~16 modules) are well-tested at ~78%; app pages,
      // components, api.ts, and hooks are largely untested (~0%) and dominate
      // the file count, giving a blended total near 22-23%.
      // lines/statements floor is set just below current blended total so that
      // regressions (dropping lib coverage or removing tests) are caught without
      // demanding near-complete UI coverage at MVP.
      // Raise incrementally as component test coverage grows.
      thresholds: {
        lines: 22,
        functions: 40,
        branches: 30,
        statements: 22,
      },
    },
  },
});
