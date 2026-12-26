#!/usr/bin/env bash
# Shared failure alert for scheduled workflows: posts to ALERT_WEBHOOK_URL when
# configured, and always opens (or comments on) a GitHub issue so failures are
# visible to the repo owner without a new public page.
set -uo pipefail
title="${ALERT_TITLE:-GreenLight workflow failed: ${GITHUB_WORKFLOW:-workflow}}"
run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"
body="${ALERT_BODY:-Run: ${run_url}}"
if [ -n "${ALERT_WEBHOOK_URL:-}" ]; then
  payload=$(jq -n --arg text "$title ($body)" '{text: $text, content: $text}')
  curl -fsS -X POST -H 'Content-Type: application/json' -d "$payload" "$ALERT_WEBHOOK_URL" || echo "Webhook alert failed"
fi
if command -v gh >/dev/null 2>&1 && [ -n "${GITHUB_REPOSITORY:-}" ]; then
  existing=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 100 --json number,title \
    --jq ".[] | select(.title == \"$title\") | .number" 2>/dev/null | head -1 || true)
  if [ -n "$existing" ]; then
    gh issue comment "$existing" --repo "$GITHUB_REPOSITORY" --body "Still failing. $body" || echo "Issue comment failed"
  else
    gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --body "A scheduled GreenLight workflow failed. $body" || echo "Issue create failed"
  fi
fi
exit 0
