#!/usr/bin/env bash
set -euo pipefail

# Env: RELEASE_VERSION (optional Like_X.Y.Z override). Writes version= or reason= to GITHUB_OUTPUT.
num='(0|[1-9][0-9]*)'

if [[ -n "${RELEASE_VERSION:-}" ]]; then
  if [[ ! "$RELEASE_VERSION" =~ ^Like_$num\.$num\.$num$ ]]; then
    echo "::error::release-version '$RELEASE_VERSION' is not Like_X.Y.Z"
    echo "reason=bad release-version" >> "$GITHUB_OUTPUT"
    exit 0
  fi
  echo "version=$RELEASE_VERSION" >> "$GITHUB_OUTPUT"
  echo "Release page: $RELEASE_VERSION (release-version input)"
  exit 0
fi

# Query the public central repository, not the caller's checkout or action ref.
# --refs omits the extra peeled refs produced by annotated tags.
# Released versions lose their tag (qa-tests release-tag.mjs), so the lowest tag is the
# oldest release still open: a 7.0.x hotfix keeps reporting to 7.0.x while 7.1.0 waits.
tags=$(GIT_TERMINAL_PROMPT=0 git ls-remote --tags --refs https://github.com/Like-Spinco/deploy-gates.git)
tag=$(
  awk '
    {
      tag = $2
      sub(/^refs\/tags\//, "", tag)
      if (tag ~ /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/) print tag
    }
  ' <<< "$tags" | LC_ALL=C sort -V | head -n 1
)

if [[ -z "$tag" ]]; then
  echo "::error::No X.Y.Z release tags found in Like-Spinco/deploy-gates; the deploy is not on any release page."
  echo "reason=no release tag" >> "$GITHUB_OUTPUT"
  exit 0
fi

echo "version=Like_$tag" >> "$GITHUB_OUTPUT"
echo "Release page: Like_$tag"
