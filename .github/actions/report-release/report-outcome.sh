#!/usr/bin/env bash
set -euo pipefail

# Env: RESOLVED, CHECKED_OUT, REPORTED, REFRESHED (step outcomes), REFRESH, RESOLVE_REASON, REPORT_REASON.
if [ "${REPORTED:-}" = success ]; then
  outcome=success reason=""
  [ "${REFRESH:-}" != true ] || [ "${REFRESHED:-}" = success ] || reason="page refresh not started"
else
  outcome=failure
  if [ -n "${RESOLVE_REASON:-}" ]; then reason=$RESOLVE_REASON
  elif [ "${RESOLVED:-}" != success ]; then reason="tag lookup failed"
  elif [ "${CHECKED_OUT:-}" != success ]; then reason="qa-tests not readable"
  else reason=${REPORT_REASON:-}
  fi
fi
echo "outcome=$outcome" >> "$GITHUB_OUTPUT"
echo "reason=$reason" >> "$GITHUB_OUTPUT"
[ -z "$reason" ] || echo "::warning title=Release page::$reason"
