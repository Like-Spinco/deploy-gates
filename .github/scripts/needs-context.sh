#!/usr/bin/env bash
# NEEDS (caller's toJSON(needs)) + EXTRA_TIMES -> state, times, links, sha; stage jobs are build, migrate, deploy, switch.
set -euo pipefail

needs=${NEEDS:-}
[ -n "$needs" ] || needs='{}'
jq -e 'type == "object"' <<<"$needs" >/dev/null 2>&1 || { echo "::warning::needs is not a JSON object"; needs='{}'; }

stages='{"build":"Build","migrate":"Migrate","deploy":"Deploy","switch":"Switch"}'
times='{}'

# One malformed string loses only itself; several objects in one string are merged, like slack-card does.
merge_times() {
  local parsed
  [ -n "$1" ] || return 0
  if parsed=$(jq -sc 'map(select(type == "object")) | add // {}' <<<"$1" 2>/dev/null); then
    times=$(jq -nc --argjson a "$times" --argjson b "$parsed" '$a + $b')
  else
    echo "::warning::ignored malformed times: ${1:0:80}"
  fi
}

state=$(jq -r '[.[]?.result] | if any(. == "failure" or . == "cancelled") then "failure" else "success" end' <<<"$needs")

merge_times "$(jq -c --argjson s "$stages" '
  to_entries | map(select($s[.key] and ((.value.outputs.seconds // "") | tostring | test("^[0-9]+$")))
    | {($s[.key]): .value.outputs.seconds}) | add // {}' <<<"$needs")"
while IFS= read -r raw; do merge_times "$raw"; done < <(jq -r '.[]?.outputs.times // empty | gsub("\n"; " ")' <<<"$needs")
merge_times "${EXTRA_TIMES:-}"

times=$(jq -c 'with_entries(select((.key | ascii_downcase) != "report" and (.value | tostring | test("^[0-9]+$")))
  | .value |= tonumber)' <<<"$times")
[ "$times" != '{}' ] || times=""

links=$(jq -c --argjson s "$stages" '
  to_entries | map(select($s[.key] and ((.value.outputs.url // "") | startswith("https://")))
    | {($s[.key]): .value.outputs.url}) | add // {}' <<<"$needs")

sha=$(jq -r '.build.outputs.sha // ""' <<<"$needs")
[[ "$sha" =~ ^[0-9a-f]{7,40}$ ]] || sha=""

{
  echo "state=$state"
  echo "times=$times"
  echo "links=$links"
  echo "sha=$sha"
} >> "${GITHUB_OUTPUT:-/dev/stdout}"
