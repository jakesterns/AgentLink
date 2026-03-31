# AgentLink — MVP Release Readiness

This document defines what "release-candidate shape" means for AgentLink and how to verify it locally and in CI before a GitHub/open-source release.

---

## Canonical release gate

Run the full release gate locally:

```sh
make release-gate
# or equivalently:
pnpm run release:gate
```

Both commands delegate to **`scripts/release-gate.js`** — the single cross-platform source of truth for the full-stack gate. The script requires only Node >= 20, which is already mandated by this repo's `engines` field. No Bash or platform-specific shell is required; the gate runs on macOS, Linux, and Windows.

They are identical in scope; `make` and `pnpm` are interchangeable entry points.

`make validate` / `pnpm run validate` are backwards-compatible aliases for `release-gate`.

This answers one question: **"Is this repo GitHub/open-source release ready right now?"**

All steps must exit 0. Any failure (including a coverage threshold miss) means the repo is **not** in release-candidate shape.

---

## What the release gate enforces

| Step | Command | Pass condition |
| --- | --- | --- |
| Install | `pnpm install --frozen-lockfile` | Clean dependency resolution |
| Build | `pnpm run build` | All TS packages compile without error |
| Typecheck | `pnpm run typecheck` | Zero TypeScript errors across all packages |
| JS/TS coverage | `pnpm run coverage` | All workspace thresholds met (see below) |
| API install | `pip install -r apps/api/requirements.txt` | Python dependencies resolve |
| API tests + coverage | `cd apps/api && python -m pytest` | All pytest suites pass **and** coverage ≥ 64% |

---

## Enforced coverage thresholds

Coverage is enforced — CI fails if any workspace falls below its floor.

### `packages/utils` (Vitest v8)

| Metric     | Threshold |
| ---------- | --------- |
| Lines      | ≥ 80%     |
| Functions  | ≥ 80%     |
| Branches   | ≥ 70%     |
| Statements | ≥ 80%     |

Configured in: `packages/utils/vitest.config.ts` → `test.coverage.thresholds`

**Rationale**: Small module (~4 exported helpers). `withRetry`, `isExpired`, `safeJsonParse`, `generateId`, and `createLogger` are all tested. High threshold is achievable.

### `packages/config` (Vitest v8)

| Metric     | Threshold |
| ---------- | --------- |
| Lines      | ≥ 80%     |
| Functions  | ≥ 80%     |
| Branches   | ≥ 70%     |
| Statements | ≥ 80%     |

Configured in: `packages/config/vitest.config.ts` → `test.coverage.thresholds`

**Rationale**: Small module (2 exported functions + 1 constant). `loadNodeConfig` and `resolveLogLevel` are both tested with defaults and overrides.

### `apps/web` (Vitest v8)

| Metric     | Threshold |
| ---------- | --------- |
| Lines      | ≥ 22%     |
| Functions  | ≥ 40%     |
| Branches   | ≥ 30%     |
| Statements | ≥ 22%     |

Configured in: `apps/web/vitest.config.ts` → `test.coverage.thresholds`

**Rationale**: ~16 lib modules (nodeActivityDiff, auditPagination, taskDisplay, etc.) have unit tests at ~78% coverage. App pages, components, `api.ts`, and hooks are largely untested (~0%) and dominate the file count, giving a blended total near 22–23%. The floor gates the tested library layer without demanding near-complete UI coverage. Raise toward 45% as component and page coverage improves.

### `apps/node` (Vitest v8)

| Metric     | Threshold |
| ---------- | --------- |
| Lines      | ≥ 55%     |
| Functions  | ≥ 55%     |
| Branches   | ≥ 40%     |
| Statements | ≥ 55%     |

Configured in: `apps/node/vitest.config.ts` → `test.coverage.thresholds`

**Rationale**: config, identity, enrollment, capabilities, heartbeat, runtimeInventory, discoveryScheduler, loader, wsClient, and taskPoller are all tested. Untested: `index.ts` (startup orchestration). These floors reflect the tested business-logic core.

### `apps/api` (pytest-cov)

| Metric             | Threshold |
| ------------------ | --------- |
| Combined coverage  | ≥ 64%     |

Configured in: `apps/api/pyproject.toml` → `tool.pytest.ini_options.addopts` (`--cov-fail-under=64`)

**Rationale**: All major routers (nodes, agents, tasks, artifacts, audit, health) have dedicated test modules. 64% reflects the achieved baseline once all test fixtures were updated to match the current API contract (enrollment 201, JWT tokens, `public_key` field). Raise toward 70% as additional test modules are added.

---

## Per-workspace commands

### Shared packages

```sh
pnpm --filter @agentlink/utils test
pnpm --filter @agentlink/utils coverage
pnpm --filter @agentlink/config test
pnpm --filter @agentlink/config coverage
```

### JS/TS workspace (turbo-orchestrated)

```sh
# Fast test pass (no coverage overhead — use during development)
pnpm run test                         # from repo root
pnpm --filter @agentlink/web test     # web only
pnpm --filter @agentlink/node test    # node only

# Coverage report (terminal summary + json-summary artifact)
pnpm run coverage                     # from repo root — enforces thresholds
pnpm --filter @agentlink/web coverage
pnpm --filter @agentlink/node coverage
```

### Python API

```sh
# Tests always run with coverage and threshold enforcement
make api-test
# or directly:
cd apps/api && python -m pytest
```

---

## CI pipeline

CI runs on every push and pull request to `main` via `.github/workflows/ci.yml`.

| Job | What it does |
| --- | --- |
| `release-gate` | Sets up Node + Python, runs `node scripts/release-gate.js`, uploads all coverage artifacts; the branch-protection target |

CI and local are now identical in execution path: both invoke `scripts/release-gate.js` directly. There is no separate reproduction of gate logic in YAML.

**Branch protection**: require the `MVP release gate` status check to pass before merging into `main`. (GitHub uses the job's display `name:` field — `MVP release gate` — not the job ID `release-gate`.)

**Wiring verification**: after the gate runs, a verification step confirms that `package.json` and `Makefile` still delegate to `scripts/release-gate.js`. This catches any drift in local entrypoints before it reaches `main`.

**Coverage artifacts**: uploaded with `if: always()` so they are preserved for inspection even when the gate fails partway through. Artifact names: `web-coverage`, `node-coverage`, `api-coverage`.

---

## Coverage artifact locations

| Workspace | Format | Path |
| --- | --- | --- |
| `packages/utils` | Terminal text summary | stdout of `pnpm --filter @agentlink/utils coverage` |
| `packages/utils` | JSON summary | `packages/utils/coverage/coverage-summary.json` |
| `packages/config` | Terminal text summary | stdout of `pnpm --filter @agentlink/config coverage` |
| `packages/config` | JSON summary | `packages/config/coverage/coverage-summary.json` |
| `apps/web` | Terminal text summary | stdout of `pnpm run coverage` |
| `apps/web` | JSON summary | `apps/web/coverage/coverage-summary.json` |
| `apps/node` | Terminal text summary | stdout of `pnpm run coverage` |
| `apps/node` | JSON summary | `apps/node/coverage/coverage-summary.json` |
| `apps/api` | Terminal text (missing lines) | stdout of `python -m pytest` |
| `apps/api` | XML (Cobertura) | `apps/api/coverage.xml` |

Coverage output directories (`packages/*/coverage/`, `apps/*/coverage/`, `apps/api/coverage.xml`) are excluded from version control via `.gitignore`.

---

## Pre-release checklist

Before tagging a release or opening the repo publicly, verify:

- [ ] `make release-gate` (or `pnpm run release:gate`) exits 0 from a clean checkout
- [ ] `release-gate` CI job is green on the target commit
- [ ] No `TODO: Phase 2`, `TODO: crypto`, or `TODO: full impl` stubs in public-facing API surface (`grep -r "TODO:" packages/ apps/`)
- [ ] `.env.example` covers all required environment variables
- [ ] `README.md` quickstart matches the actual `make install && make dev` flow
- [ ] `apps/api/alembic/` migrations are up to date with current models
- [ ] No plaintext secrets or credentials committed (`git log --all -p | grep -i 'secret\|password\|token'`)

---

## Known exclusions and accepted gaps

| Item | Status | Notes |
| --- | --- | --- |
| `apps/node` index.ts | Not tested | Startup orchestration wires all modules together. The underlying modules (config, identity, enrollment, heartbeat, taskPoller, wsClient, etc.) are individually tested. Integration test or mock-heavy unit test deferred to Phase 2. |
| `apps/web` component tests | Partial | Pages, TasksClient, NodeActivitySection, and other React components are not unit-tested. Integration test exists for the audit page only. Threshold set conservatively to reflect this. |
| `apps/web` api.ts | Not tested | Fetch wrapper functions; covered indirectly by integration tests. |
| Adapter tests | Stub only | `adapters/openclaw` and `adapters/generic-rest` are stubs; meaningful tests require a real adapter implementation. Loader tests confirm non-fatal failure handling with mocked adapters. |
| End-to-end / integration tests | Not present | Full-stack (web → API → node → adapter) tests are Phase 2. |
| `apps/web` lint | Not in gate | Next.js ESLint is configured; `pnpm run lint` is a separate step. Add to gate once lint warnings are resolved. |
| Threshold increases | Deferred | Thresholds are MVP baselines. Raise `apps/web` toward 60% and `apps/node` toward 70% as untested modules gain coverage. |

---

## MVP release decision

### GitHub/open-source MVP release-ready: YES

As of M90 the following quality criteria are met:

- Canonical, cross-platform release gate (`scripts/release-gate.js`) is enforced identically in local and CI execution.
- All workspaces with significant runtime logic have automated test coverage with enforced thresholds: `packages/utils` (≥80%), `packages/config` (≥80%), `apps/web` lines (≥22%), `apps/node` lines (≥55%), `apps/api` (≥64%).
- Every layer of the MVP execution path is tested: shared utils, shared config, node identity/enrollment/heartbeat/capabilities/discovery, adapter loading, WebSocket client, and the full task poller lifecycle including failure classification and cancellation.
- CI's single `release-gate` job runs the exact same gate as `make release-gate` / `pnpm run release:gate`, with wiring verified at every PR.
- The remaining exclusions (index.ts orchestration, web component tests, adapter stubs, E2E) are documented, understood, and not blockers at MVP scope.

The repo is ready for GitHub/open-source release under the current MVP criteria.
