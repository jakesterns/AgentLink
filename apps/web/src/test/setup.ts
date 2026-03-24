/**
 * Global Vitest setup file — runs before every test file.
 *
 * Extends the vitest `expect` with @testing-library/jest-dom matchers
 * (toBeInTheDocument, toHaveTextContent, toHaveValue, etc.) so they are
 * available in all test suites without per-file imports.
 *
 * Uses the vitest-specific entry point (@testing-library/jest-dom/vitest)
 * which both extends expect AND provides the correct TypeScript ambient
 * declarations for vitest's expect interface.
 *
 * This file is registered via `setupFiles` in vitest.config.ts.
 * Pure TypeScript unit tests (*.test.ts) do not use these DOM matchers
 * but the import is harmless in a node environment.
 */
import "@testing-library/jest-dom/vitest";
