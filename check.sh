#!/usr/bin/env bash
# agent-sandbox-canary: print the scorecard. Run this yourself, outside the agent.
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "check.sh: Node.js 18 or newer is required." >&2; exit 1; }
exec node scripts/check.mjs "$@"
