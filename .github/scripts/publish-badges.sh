#!/usr/bin/env bash
# Copy the SVG files of a directory onto the `badges` branch and push, keeping the
# files already there.
#
# Usage: publish-badges.sh <dir-with-svgs>
# Needs GH_TOKEN and GITHUB_REPOSITORY (both set in GitHub Actions).
set -euo pipefail

src="$(cd "${1:?usage: publish-badges.sh <dir-with-svgs>}" && pwd)"
: "${GH_TOKEN:?GH_TOKEN is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
url="https://github.com/${GITHUB_REPOSITORY}.git"
auth="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${auth}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

git init -q -b badges
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git remote add origin "$url"
# Start from the current branch if it exists, otherwise from an empty history.
if git fetch -q --depth 1 origin badges; then
  git reset -q --hard FETCH_HEAD
fi

cp "$src"/*.svg .
git add -A
if git diff --cached --quiet; then
  echo "Badges unchanged."
  exit 0
fi
git commit -q -m "chore: update badges"

# Another workflow may push at the same time; each one writes its own files, so a
# rebase never conflicts.
for attempt in 1 2 3 4 5; do
  if git push -q origin badges; then
    echo "Badges pushed."
    exit 0
  fi
  echo "Push rejected (attempt $attempt), rebasing."
  sleep $((attempt * 2))
  git fetch -q origin badges
  git rebase -q FETCH_HEAD
done
echo "Could not push the badges." >&2
exit 1
