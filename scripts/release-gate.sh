#!/usr/bin/env bash
#
# DEPRECATED — superseded by scripts/release-gate.js (M88/M89).
#
# This file is no longer the canonical release gate and is not referenced
# by any entrypoint (make, pnpm, CI). It is retained only to preserve git
# history context. Do not run or modify it.
#
# Use the cross-platform Node.js gate instead:
#
#   node scripts/release-gate.js    # direct (Node >= 20, no Bash required)
#   pnpm run release:gate            # via package.json
#   make release-gate                # via Makefile

echo "ERROR: scripts/release-gate.sh is deprecated. Use scripts/release-gate.js instead." >&2
echo "  node scripts/release-gate.js" >&2
echo "  pnpm run release:gate" >&2
echo "  make release-gate" >&2
exit 1
