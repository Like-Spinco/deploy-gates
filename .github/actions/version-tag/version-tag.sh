#!/usr/bin/env bash
set -euo pipefail

# Rule B (releases.md, section 1). Env: SHA (full commit), REPOSITORY (owner/name), GH_TOKEN
# (contents: write on REPOSITORY), RELEASE_BRANCHES (globs), BRANCH (optional, else the PR's
# head branch). Writes version=, created= and kind= to GITHUB_OUTPUT; never moves a tag.
num='(0|[1-9][0-9]*)'
api=${GITHUB_API_URL:-https://api.github.com}
server=${GITHUB_SERVER_URL:-https://github.com}

if [[ ! "${SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::sha '${SHA:-}' is not a full commit sha"
  exit 1
fi
if [[ ! "${REPOSITORY:-}" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "::error::repository '${REPOSITORY:-}' is not owner/name"
  exit 1
fi

github() {
  curl -fsS --max-time 20 -H "Authorization: Bearer $GH_TOKEN" \
    -H "Accept: application/vnd.github+json" "$@"
}

# tag -> commit; an annotated tag's peeled ^{} line gives its commit.
auth=$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')
refs=$(GIT_TERMINAL_PROMPT=0 git -c "http.extraHeader=Authorization: Basic $auth" \
  ls-remote --tags "$server/$REPOSITORY.git")
tags=$(
  awk -v re="^v$num\\\\.$num\\\\.$num\$" '
    {
      tag = $2
      sub(/^refs\/tags\//, "", tag)
      peeled = sub(/\^\{\}$/, "", tag)
      if (tag !~ re) next
      if (peeled || !(tag in commit)) commit[tag] = $1
    }
    END { for (tag in commit) print substr(tag, 2), commit[tag] }
  ' <<< "$refs" | LC_ALL=C sort -V
)

summary() {
  echo "$1"
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "### Version: \`$2\`"$'\n\n'"$1" >> "$GITHUB_STEP_SUMMARY"
}

# Same code deployed again or a rollback: the commit keeps its version.
own=$(awk -v sha="$SHA" '$2 == sha { tag = $1 } END { if (tag) print tag }' <<< "$tags")
if [[ -n "$own" ]]; then
  { echo "version=v$own"; echo "created=false"; echo "kind=existing"; } >> "$GITHUB_OUTPUT"
  summary "Commit ${SHA:0:7} already has v$own: reused." "v$own"
  exit 0
fi

branch=${BRANCH:-}
if [[ -z "$branch" ]]; then
  branch=$(
    github "$api/repos/$REPOSITORY/commits/$SHA/pulls" |
      jq -r --arg sha "$SHA" '[.[] | select(.merged_at != null and .merge_commit_sha == $sha)][0].head.ref // empty'
  )
fi
kind=hotfix
for pattern in ${RELEASE_BRANCHES:-}; do
  # shellcheck disable=SC2053 # glob on purpose
  if [[ -n "$branch" && "$branch" == $pattern ]]; then kind=release; fi
done

last=$(tail -n 1 <<< "$tags" | cut -d' ' -f1)
if [[ -z "$last" ]]; then
  version=v1.0.0
else
  IFS=. read -r major minor patch <<< "$last"
  if [[ "$kind" == release ]]; then
    version="v$major.$((minor + 1)).0"
  else
    version="v$major.$minor.$((patch + 1))"
  fi
fi

# Creating a ref that exists fails (422): a tag is never moved.
jq -nc --arg ref "refs/tags/$version" --arg sha "$SHA" '{ref: $ref, sha: $sha}' |
  github -X POST "$api/repos/$REPOSITORY/git/refs" --data @- > /dev/null

{ echo "version=$version"; echo "created=true"; echo "kind=$kind"; } >> "$GITHUB_OUTPUT"
summary "$version on ${SHA:0:7}: $kind (branch '${branch:-unknown}'), previous ${last:+v}${last:-none}." "$version"
