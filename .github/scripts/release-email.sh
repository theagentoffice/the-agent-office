#!/usr/bin/env bash
# Asks the send-release-email Edge Function to email this release (#592).
#   release-email.sh test   the internal test list only
#   release-email.sh send   every user, once per version; a re-run finishes a failed send
# Needs GITHUB_REF_NAME (the v-tag) and RELEASE_EMAIL_SECRET.
set -euo pipefail

mode="$1"
version="${GITHUB_REF_NAME#v}"
file="releases/$version.md"
url="https://hxqmsyucmccdohamoapl.supabase.co/functions/v1/send-release-email"

if [ -z "${RELEASE_EMAIL_SECRET:-}" ]; then
  echo "::error::RELEASE_EMAIL_SECRET is not set, so no release email was sent."
  exit 1
fi
if [ ! -f "$file" ]; then
  echo "::error::Missing release notes: $file"
  exit 1
fi

status=$(jq -n --arg mode "$mode" --arg version "$version" --rawfile notes "$file" '{mode: $mode, version: $version, notes: $notes}' |
  curl -sS -o response.json -w '%{http_code}' -X POST "$url" \
    -H 'content-type: application/json' \
    -H "x-release-secret: $RELEASE_EMAIL_SECRET" \
    --data-binary @-)
cat response.json
echo

# 409: every eligible user was emailed or skipped on an earlier run.
if [ "$status" = 409 ] && [ "$mode" = send ]; then
  echo "::notice::$version was already emailed to everyone, so nothing was sent again."
  exit 0
fi
# Anything but 200 means someone eligible was not emailed. A send resumes where
# it stopped, so re-running this job emails only them.
if [ "$status" != 200 ] || [ "$(jq -r '.email.failed' response.json)" != 0 ]; then
  hint=""
  [ "$mode" = send ] && hint=" Re-run this job to email the rest."
  echo "::error::The $mode release email did not reach everyone ($status): $(jq -r '.error // .emailError // empty' response.json).$hint"
  exit 1
fi
echo "::notice::$version $mode email: $(jq -c '{recipientCount, email}' response.json)"
