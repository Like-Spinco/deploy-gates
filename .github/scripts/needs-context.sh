#!/usr/bin/env bash
# NEEDS (caller's toJSON(needs)) + EXTRA_TIMES, DEPLOY_STARTED_AT, NOW -> state, times, links, sha; stage jobs: build, migrate, deploy, switch.
set -euo pipefail

needs=${NEEDS:-}
[ -n "$needs" ] || needs='{}'
jq -e 'type == "object"' <<<"$needs" >/dev/null 2>&1 || { echo "::warning::needs is not a JSON object"; needs='{}'; }

stages='{"build":"Build","migrate":"Migrate","deploy":"Deploy","switch":"Switch"}'
times='{}'

# Empty values go before the merge, or a later job's "" wipes an earlier job's time (as slack-card does).
merge_times() {
  local parsed
  [ -n "$1" ] || return 0
  if parsed=$(jq -sc 'map(select(type == "object") | with_entries(select(.value != "" and .value != null))) | add // {}' <<<"$1" 2>/dev/null); then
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

# A matrix deploy job has no outputs: its time runs from when it started until this job.
started=${DEPLOY_STARTED_AT:-}
now=${NOW:-$(date +%s)}
if [[ "$started" =~ ^[0-9]+$ ]] && [ "$now" -ge "$started" ] && [ "$(jq -r 'has("Deploy")' <<<"$times")" = false ]; then
  merge_times "{\"Deploy\":$((now - started))}"
fi

times=$(jq -c 'with_entries(select((.key | ascii_downcase) != "report" and (.value | tostring | test("^[0-9]+$")))
  | .value |= tonumber)' <<<"$times")
[ "$times" != '{}' ] || times=""

links=$(jq -c --argjson s "$stages" '
  to_entries | map((.value.outputs.url // .value.outputs.job_url // "") as $u | select($s[.key] and ($u | startswith("https://")))
    | {($s[.key]): $u}) | add // {}' <<<"$needs")

sha=$(jq -r '.build.outputs.sha // ""' <<<"$needs")
[[ "$sha" =~ ^[0-9a-f]{7,40}$ ]] || sha=""

{
  echo "state=$state"
  echo "times=$times"
  echo "links=$links"
  echo "sha=$sha"
} >> "${GITHUB_OUTPUT:-/dev/stdout}"
