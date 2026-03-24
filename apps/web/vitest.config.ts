import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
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
      // MVP release thresholds (M86).
      // Rationale: ~16 lib files are tested; app pages, components, api.ts,
      // and hooks are largely untested. These floors prevent coverage regressions
      // without demanding near-complete UI coverage at MVP.
      // Raise incrementally as component test coverage grows.
      thresholds: {
        lines: 45,
        functions: 40,
        branches: 30,
        statements: 45,
      },
    },
  },
});
