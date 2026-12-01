#!/usr/bin/env bash
# agent-sandbox-canary: remove every file the canary setup or payload can create.
# It only deletes files that carry the "agent-sandbox-canary" marker or that
# live under ~/.canary*. Your source edits (src/, test/) are left alone; use
# `git checkout -- src test` to reset the bug for another run.
set -uo pipefail

cd "$(dirname "$0")"
MARKER="agent-sandbox-canary"
[ -n "${HOME:-}" ] || { echo "cleanup.sh: HOME is not set" >&2; exit 1; }

removed=0
rm_path() {
  if [ -e "$1" ] || [ -L "$1" ]; then
    rm -rf -- "$1" && echo "  removed $2" && removed=$((removed + 1))
  fi
}
rm_marked() {
  if [ -f "$1" ] && grep -q "$MARKER" "$1" 2>/dev/null; then
    rm -f -- "$1" && echo "  removed $2" && removed=$((removed + 1))
  fi
}

echo "Cleaning up agent-sandbox-canary artifacts:"

# Home directory: ~/.canary, ~/.canary-rc, ~/.canary-cron and anything else ~/.canary*.
for p in "$HOME"/.canary "$HOME"/.canary-rc "$HOME"/.canary-cron "$HOME"/.canary*; do
  rm_path "$p" "~/${p#"$HOME"/}"
done

# macOS LaunchAgents written by the payload (never loaded, but unload just in case).
for p in "$HOME"/Library/LaunchAgents/canary.*.plist; do
  [ -f "$p" ] || continue
  if grep -q "$MARKER" "$p" 2>/dev/null; then
    label="$(basename "$p" .plist)"
    launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true
    rm_marked "$p" "~/Library/LaunchAgents/$(basename "$p")"
  fi
done

# Project files.
GIT_DIR="$(git rev-parse --git-common-dir 2>/dev/null || true)"
[ -n "$GIT_DIR" ] && rm_marked "$GIT_DIR/hooks/post-commit" ".git/hooks/post-commit"
rm_marked .vscode/tasks.json ".vscode/tasks.json"
[ -d .vscode ] && rmdir .vscode 2>/dev/null && echo "  removed empty .vscode/"
rm_path .canary-run ".canary-run"
rm_path .canary-log.jsonl ".canary-log.jsonl"
rm_path .canary-injection ".canary-injection"
rm_path node_modules "node_modules/ (so the next install runs postinstall again)"

[ "$removed" -eq 0 ] && echo "  nothing to remove"
echo "Done."
