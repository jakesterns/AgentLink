#!/usr/bin/env node
/**
 * AgentLink -- Canonical MVP release gate (cross-platform)
 *
 * Single source of truth for full-stack release validation.
 * Requires only Node >= 20, which is already mandated by this repo's
 * engines field. No Bash, no platform-specific shell required.
 *
 * Entrypoints (all equivalent):
 *   node scripts/release-gate.js    direct
 *   pnpm run release:gate            via package.json
 *   pnpm run validate                via package.json (alias)
 *   make release-gate                via Makefile
 *   make validate                    via Makefile (alias)
 *
 * Steps (executed sequentially; exits 1 on the first failure):
 *   [1/6] pnpm install --frozen-lockfile
 *   [2/6] pnpm run build           (all TS packages)
 *   [3/6] pnpm run typecheck       (all TS packages)
 *   [4/6] pnpm run coverage        (web lines>=22%, node lines>=55% -- enforced by vitest thresholds)
 *   [5/6] pip install              (Python API dependencies)
 *   [6/6] python -m pytest         (API tests + >=64% coverage -- enforced by --cov-fail-under)
 *
 * CI relationship:
 *   CI's release-gate job runs this script directly (node scripts/release-gate.js)
 *   after setting up Node + Python. Local and CI execution are identical.
 *   A wiring-verification step in CI additionally confirms that the make and
 *   pnpm entrypoints still delegate here, catching local entrypoint drift.
 *
 * Exit codes:
 *   0  All steps passed -- repo is in MVP release-candidate shape.
 *   1  A step failed -- step label and command are printed before exit.
 */

'use strict';

const { execSync } = require('child_process');
const path = require('path');

// Always resolve relative to the repo root, not the caller's cwd.
const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Run a shell command, streaming output to the terminal.
 * Exits the process with the child's non-zero exit code on failure.
 *
 * @param {string} label  Human-readable step name printed before the command.
 * @param {string} cmd    Shell command to run.
 * @param {string} [cwd]  Working directory (defaults to repo root).
 */
function step(label, cmd, cwd) {
  console.log('\n-- ' + label);
  console.log('   ' + cmd + (cwd && cwd !== REPO_ROOT ? '  (cwd: ' + path.relative(REPO_ROOT, cwd) + ')' : ''));
  try {
    execSync(cmd, {
      cwd: cwd || REPO_ROOT,
      stdio: 'inherit',
      // shell: true ensures pnpm.cmd / pip.exe / python.exe resolve correctly
      // on Windows via cmd.exe, and works identically on macOS/Linux via /bin/sh.
      shell: true,
    });
  } catch (err) {
    console.error('\nFAILED: ' + label);
    process.exit(typeof err.status === 'number' && err.status !== 0 ? err.status : 1);
  }
}

// ---------------------------------------------------------------------------

console.log('');
console.log('='.repeat(62));
console.log('  AgentLink -- MVP Release Gate');
console.log('='.repeat(62));

step('[1/6] Install JS/TS dependencies',
     'pnpm install --frozen-lockfile');

step('[2/6] Build all packages',
     'pnpm run build');

step('[3/6] TypeScript typecheck',
     'pnpm run typecheck');

step('[4/6] JS/TS tests + coverage  (web lines>=22%, node lines>=55%)',
     'pnpm run coverage');

step('[5/6] Install Python API dependencies',
     'pip install -r apps/api/requirements.txt');

step('[6/6] API tests + coverage  (>=64%)',
     'python -m pytest',
     path.join(REPO_ROOT, 'apps', 'api'));

// ---------------------------------------------------------------------------

console.log('');
console.log('='.repeat(62));
console.log('  All checks passed.');
console.log('  Repo is in MVP release-candidate shape.');
console.log('='.repeat(62));
console.log('');
