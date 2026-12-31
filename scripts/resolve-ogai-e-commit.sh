#!/usr/bin/env bash
set -euo pipefail
# The OGAI-E commit a release builds: .github/ogai-e-commit holds the full sha, so what was tested is what ships.
# Prints commit=<sha>, the form $GITHUB_OUTPUT takes.
file="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.github/ogai-e-commit"
commit=$(cat "$file" 2>/dev/null) || { echo "::error::.github/ogai-e-commit is missing: write the full OGAI-E commit in it." >&2; exit 1; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::.github/ogai-e-commit must hold one full 40-character commit, got '$commit'" >&2; exit 1; }
echo "commit=$commit"
