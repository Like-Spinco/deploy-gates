#!/usr/bin/env bash
# slack-card.sh <state>: posts the release card, or redraws it when SLACK_TS is set.
#   states: start, running:<Stage>, waiting:<Stage>, done, failed:<Stage>, cancelled
# Env: SLACK_TOKEN, SLACK_CHANNEL, SLACK_TS, SLACK_META (JSON: app, environment, stages, sha, subject, author, actor, run_url, started,
#   actor_email, pr_author, pr_email), APPROVE_URL, JOB_URL (the current stage), LINKS (JSON: stage -> URL), TIMES (JSON: stage -> seconds),
#   RELEASE_VERSION (Like_X.Y.Z), REPORT_STATE (running, success, failure, skipped), REPORT_REASON, NOTE (context line), APPROVERS (Slack mentions on waiting), GH_TOKEN (reads deploy-gates).
# Writes ts= on a post. Slack trouble never fails a deploy: every error is a warning.
set -uo pipefail

state=${1:?state}
[ -n "${SLACK_TOKEN:-}" ] && [ -n "${SLACK_CHANNEL:-}" ] || { echo "Slack is not configured; skipped"; exit 0; }

meta_json=${SLACK_META:-}
[ -n "$meta_json" ] || meta_json='{}'
meta() { jq -r --arg k "$1" '.[$k] // ""' <<<"$meta_json"; }
esc() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
gh_api() { curl -sS --max-time 15 -H "Accept: application/vnd.github+json" ${GH_TOKEN:+-H "Authorization: Bearer $GH_TOKEN"} \
  "${GITHUB_API_URL:-https://api.github.com}/$1"; }
dur() {
  local t=$1
  if [ "$t" -ge 3600 ]; then printf '%dh %02dm' $((t / 3600)) $((t % 3600 / 60))
  elif [ "$t" -ge 60 ]; then printf '%dm %02ds' $((t / 60)) $((t % 60))
  else printf '%ds' "$t"; fi
}
api() { curl -sS --max-time 15 -X POST "https://slack.com/api/$1" -H "Authorization: Bearer $SLACK_TOKEN" \
  -H "Content-Type: application/json; charset=utf-8" --data "$2"; }

# A Slack mention for a commit email; the GitHub login as plain text when Slack has no such user.
mention() {
  local email=$1 login=$2 id="" found
  if [ -n "$email" ] && [[ "$email" != *noreply* ]]; then
    found=$(curl -sS --max-time 15 -G -H "Authorization: Bearer $SLACK_TOKEN" https://slack.com/api/users.lookupByEmail \
      --data-urlencode "email=$email")
    id=$(jq -r 'if .ok then .user.id else "" end' <<<"$found" 2>/dev/null)
    [ -n "$id" ] || echo "::warning title=Slack::users.lookupByEmail for $login: $(jq -r '.error // "no response"' <<<"$found" 2>/dev/null)" >&2
  else
    echo "::warning title=Slack::no commit email for $login; named without a mention" >&2
  fi
  if [ -n "$id" ]; then echo "<@$id>"; elif [ -n "$login" ]; then esc "$login"; fi
}
# A GitHub login's email: their latest commit here, else their public profile.
email_of() {
  local e
  e=$(gh_api "repos/${GITHUB_REPOSITORY:-}/commits?author=$1&per_page=1" 2>/dev/null | jq -r '.[0]?.commit.author.email // ""' 2>/dev/null)
  [ -n "$e" ] || e=$(gh_api "users/$1" 2>/dev/null | jq -r '.email // ""' 2>/dev/null)
  echo "$e"
}

app=$(meta app) env=$(meta environment) sha=$(meta sha) run_url=$(meta run_url)
subject=$(esc "$(meta subject)") author=$(esc "$(meta author)") actor=$(esc "$(meta actor)")
read -ra stages <<<"$(meta stages)"
[ ${#stages[@]} -gt 0 ] || stages=(Deploy)
release_version=$(esc "${RELEASE_VERSION:-}")
report_state=${REPORT_STATE:-}
report_reason=$(esc "${REPORT_REASON:-}")
has_report=false
for stage in "${stages[@]}"; do
  [ "$stage" = Report ] && has_report=true
done

current="" icon="" header=""
case "$state" in
  start) current=${stages[0]} icon="🔄" header="🚀 Deploying" ;;
  running:Report) current=Report icon="🔄" header="📝 Updating release page" ;;
  running:Switch) current=Switch icon="🔄" header="🔀 Switching traffic" ;;
  running:*) current=${state#running:} icon="🔄" header="🚀 Deploying" ;;
  waiting:*) current=${state#waiting:} icon="⏳" header="⏳ Waiting for approval" ;;
  done) header="🟢 Deployed" ;;
  cancelled) header="⚪ Cancelled" ;;
  failed:*) current=${state#failed:} icon="❌" header="🔴 Failed at ${state#failed:}" ;;
  *) echo "::warning title=Slack::unknown state $state"; exit 0 ;;
esac

# Once approved: link the gate run, name who approved it and when.
approval_at=-1 current_at=-1
for i in "${!stages[@]}"; do
  [ "${stages[$i]}" = Approval ] && approval_at=$i
  [ "${stages[$i]}" = "$current" ] && current_at=$i
done
gate_url="" approver="" approved_at=""
if [ "$approval_at" -ge 0 ] && [ -n "$sha" ] && { [ "$state" = "done" ] || [ "$current_at" -gt "$approval_at" ]; }; then
  gates="repos/${GITHUB_REPOSITORY%%/*}/deploy-gates/actions/runs"
  gate=$(gh_api "$gates?event=workflow_dispatch&per_page=50" 2>/dev/null \
    | jq -c --arg t " $env: ${sha:0:12}" '[.workflow_runs[]? | select(.display_title | endswith($t) or contains($t + " "))][0] // empty' 2>/dev/null)
  if [ -n "$gate" ]; then
    gate_id=$(jq -r .id <<<"$gate")
    gate_url=$(jq -r .html_url <<<"$gate")
    approver=$(gh_api "$gates/$gate_id/approvals" 2>/dev/null | jq -r '[.[]? | select(.state == "approved") | .user.login][0] // ""' 2>/dev/null)
    # A job waiting for approval has no steps; its started_at is when it was created.
    approved_at=$(gh_api "$gates/$gate_id/jobs" 2>/dev/null \
      | jq -r '[.jobs[]? | select(.name != "Release" and (.steps | length) > 0) | .started_at | fromdateiso8601][0] // ""' 2>/dev/null)
  fi
fi

links_json=${LINKS:-}
[ -n "$links_json" ] || links_json='{}'
# TIMES may hold several objects; later non-empty values win.
times_json=$(jq -sc 'map(with_entries(select(.value != "" and .value != null))) | add // {}' <<<"${TIMES:-}" 2>/dev/null)
[ -n "$times_json" ] || times_json='{}'
took() {
  local t
  t=$(jq -r --arg s "$1" '.[$s] // ""' <<<"$times_json" 2>/dev/null)
  [[ "$t" =~ ^[0-9]+$ ]] && dur "$t"
}
live_after=""
[ "$state" = "done" ] && [[ "$approved_at" =~ ^[0-9]+$ ]] && live_after=$(dur $(( $(date +%s) - approved_at )))
line="" seen=""
for s in "${stages[@]}"; do
  if [ "$state" = "done" ]; then
    mark="✅"
  elif [ "$state" = cancelled ]; then
    mark="⚪"
  elif [ "$s" = "$current" ]; then
    mark=$icon seen=1
  elif [ -n "$seen" ] || [ -z "$current" ]; then
    mark="▫️"
  else
    mark="✅"
  fi
  url=$(jq -r --arg s "$s" '.[$s] // ""' <<<"$links_json")
  [ "$s" = "$current" ] && [ -n "${JOB_URL:-}" ] && url=$JOB_URL
  name=$s after=""
  if [ "$mark" = "✅" ]; then
    t=$(took "$s")
    case "$s" in
      # A mention inside link text is not rendered, so who approved goes after the link.
      Approval) name="Approved" url=${gate_url:-$url} after="${approver:+ by $(mention "$(email_of "$approver")" "$approver")}${live_after:+ · live in $live_after}" ;;
      Build) name="Built${t:+ in $t}" ;;
      Migrate) name="Migrated${t:+ in $t}" ;;
      Deploy) name="Deployed${t:+ in $t}" ;;
      Switch) name="Switched${t:+ in $t}" ;;
      *) name="$s${t:+ · $t}" ;;
    esac
  fi
  if [ "$s" = Report ]; then
    name="Release page${release_version:+ ($release_version)}"
    case "$report_state" in
      running) mark="🔄" ;;
      success) mark="✅"; t=$(took Report); name+="${t:+ in $t}"; after="${report_reason:+ ⚠️ $report_reason}" ;;
      failure)
        if [ -n "$report_reason" ]; then mark="🔴"; name+=" ($report_reason)"
        else mark="⚠️"; name+=" (report failed)"; fi ;;
      skipped) mark="⚪"; name+=" (skipped)" ;;
      *)
        # An earlier deployment failure must not mark a report as completed.
        mark="▫️"
        if [ "$state" = "done" ] || [ "$state" = cancelled ]; then
          mark="⚪"; name+=" (not run)"
        fi ;;
    esac
    [ "$mark" = "▫️" ] || url=${url:-$run_url}
  fi
  if [ "$state" = "waiting:$s" ] && [ -n "${APPROVE_URL:-}" ]; then
    label="*<$APPROVE_URL|Approve>*"
  elif [ -n "$url" ]; then
    label="<$url|$name>"
  elif [ "$mark" = "✅" ] || [ "$mark" = "❌" ] || [ "$s" = "$current" ]; then
    label="<$run_url|$name>"
  else
    label=$name
  fi
  line+="${line:+   }$mark $label$after"
done

note=${NOTE:-}

repo_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}"
title="$header: *$app → $env*"
if [ -n "$sha" ]; then
  commit="<$repo_url/commit/$sha|\`${sha:0:7}\`> $subject${author:+ — $author}"
else
  commit="Manual run${actor:+ by $actor}"
fi

payload=$(jq -nc --arg channel "$SLACK_CHANNEL" --arg ts "${SLACK_TS:-}" --arg text "$header: $app → $env ${sha:0:7}" \
  --arg title "$title" --arg commit "$commit" --arg line "$line" --arg note "$note" '
  {channel: $channel, text: $text, unfurl_links: false, unfurl_media: false,
   blocks: ([
     {type: "section", text: {type: "mrkdwn", text: ($title + "\n" + $commit)}},
     {type: "section", text: {type: "mrkdwn", text: $line}}
   ] + (if $note == "" then [] else [{type: "context", elements: [{type: "mrkdwn", text: $note}]}] end))}
  + (if $ts == "" then {} else {ts: $ts} end)')
[ -n "$payload" ] || { echo "::warning title=Slack::could not build the message"; exit 0; }

method=chat.postMessage
[ -n "${SLACK_TS:-}" ] && method=chat.update
response=$(api "$method" "$payload") || { echo "::warning title=Slack::$method request failed"; exit 0; }
if [ "$(jq -r .ok <<<"$response")" != true ]; then
  echo "::warning title=Slack::$method: $(jq -r '.error // "unknown error"' <<<"$response")"
  exit 0
fi
if [ -z "${SLACK_TS:-}" ]; then
  echo "ts=$(jq -r .ts <<<"$response")" >>"${GITHUB_OUTPUT:-/dev/null}"
fi
echo "Slack: $state"

# chat.update never notifies, so these states get a thread reply naming every channel member; @channel is silent in threads.
release="*$app → $env*${sha:+ \`${sha:0:7}\`}"
case "$state" in
  waiting:*)
    started=$(meta started) ready=""
    [[ "$started" =~ ^[0-9]+$ ]] && ready=", $(dur $(( $(date +%s) - started ))) after the start"
    note="⏳ $release is ready for approval$ready${APPROVE_URL:+: *<$APPROVE_URL|Approve>*}" ;;
  done)
    if t=$(took Switch); then note="🟢 $release is live: traffic switched in $t"
    elif t=$(took Deploy); then note="🟢 $release deployed in $t"
    else note="🟢 $release deployed"; fi
    note+="${live_after:+, $live_after after approval}" ;;
  cancelled) note="⚪ $release cancelled" ;;
  failed:*) note="🔴 $release failed at ${state#failed:}: <${JOB_URL:-$run_url}|View in GitHub Actions>" ;;
  *) exit 0 ;;
esac
if [ "$has_report" = true ]; then
  if [ -n "$release_version" ]; then
    note+=" · release page \`$release_version\`"
  fi
  case "$report_state" in
    failure) note+=" · release page report failed${report_reason:+: $report_reason}" ;;
    success) note+="${report_reason:+ · $report_reason}" ;;
    skipped) note+=" · release page report skipped" ;;
  esac
fi
[ -n "${SLACK_TS:-}" ] || exit 0

who=$(mention "$(meta actor_email)" "$(meta actor)")
case "$state" in
  waiting:*) who+="${APPROVERS:+ $APPROVERS}" ;;
  failed:*)
    if [ -n "$(meta pr_author)" ] && [ "$(meta pr_author)" != "$(meta actor)" ]; then
      who+=" $(mention "$(meta pr_email)" "$(meta pr_author)")"
    fi ;;
  cancelled) who="" ;;
esac
[ -z "$who" ] || note="$who $note"

reply=$(jq -nc --arg channel "$SLACK_CHANNEL" --arg ts "$SLACK_TS" --arg text "$note" \
  '{channel: $channel, thread_ts: $ts, text: $text, unfurl_links: false, unfurl_media: false}')
response=$(api chat.postMessage "$reply") || { echo "::warning title=Slack::thread reply failed"; exit 0; }
[ "$(jq -r .ok <<<"$response")" = true ] || echo "::warning title=Slack::thread reply: $(jq -r '.error // "unknown error"' <<<"$response")"
