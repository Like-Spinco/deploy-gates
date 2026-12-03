#!/usr/bin/env bash
set -euo pipefail

# Query the public central repository, not the caller's checkout or action ref.
# --refs omits the extra peeled refs produced by annotated tags.
tags=$(GIT_TERMINAL_PROMPT=0 git ls-remote --tags --refs https://github.com/Like-Spinco/deploy-gates.git)
tag=$(
  awk '
    {
      tag = $2
      sub(/^refs\/tags\//, "", tag)
      if (tag ~ /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/) print tag
    }
  ' <<< "$tags" | LC_ALL=C sort -V | tail -n 1
)

if [[ -z "$tag" ]]; then
  echo "::warning::No X.Y.Z release tags found in Like-Spinco/deploy-gates; skipping the release report."
  exit 0
fi

echo "version=Like_$tag" >> "$GITHUB_OUTPUT"
echo "Release page: Like_$tag"
