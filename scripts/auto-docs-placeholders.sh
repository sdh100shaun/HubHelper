#!/usr/bin/env bash
# Creates placeholder settings for the auto-docs workflow (.github/workflows/auto-docs.md)
# so the names exist on GitHub before the auto-docs GitHub App does.
#
#   scripts/auto-docs-placeholders.sh [owner/repo]
#
# Needs the GitHub CLI, signed in with admin access to the repository. Creates the
# `auto-docs` environment if needed; the private key is a secret of that environment, so only
# the workflow's safe-output jobs can read it. Existing values are left alone, so it never
# overwrites a real setting. While AUTO_DOCS_APP_CLIENT_ID starts with PLACEHOLDER, the
# workflow's gate skips every run, so nothing is spent on inference.
#
# Replace them once the App exists (see docs/AUTO_DOCS_WORKFLOW_PLAN.md, "GitHub App"):
#   gh variable set AUTO_DOCS_APP_CLIENT_ID --body "<client-id>"
#   gh variable set AUTO_DOCS_APP_SLUG --body "<app-slug>"
#   gh secret set AUTO_DOCS_APP_PRIVATE_KEY --env auto-docs < <path-to-private-key.pem>

set -euo pipefail

repo="${1:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}"

environment=auto-docs

# Only create the environment if it is missing, so existing protection rules are untouched.
if gh api "repos/$repo/environments/$environment" --silent 2>/dev/null; then
  echo "Environment $environment already exists; left as it is."
else
  gh api -X PUT "repos/$repo/environments/$environment" --silent
  echo "Environment $environment created."
fi

variables=$(gh variable list --repo "$repo" --json name --jq '.[].name')
secrets=$(gh secret list --repo "$repo" --env "$environment" --json name --jq '.[].name')

set_variable() {
  if grep -qx "$1" <<<"$variables"; then
    echo "Variable $1 already exists; left as it is."
  else
    gh variable set "$1" --repo "$repo" --body "$2"
    echo "Variable $1 set to a placeholder."
  fi
}

set_secret() {
  if grep -qx "$1" <<<"$secrets"; then
    echo "Secret $1 already exists in the $environment environment; left as it is."
  else
    gh secret set "$1" --repo "$repo" --env "$environment" --body "$2"
    echo "Secret $1 set to a placeholder in the $environment environment."
  fi
}

set_variable AUTO_DOCS_APP_CLIENT_ID PLACEHOLDER_CLIENT_ID
set_variable AUTO_DOCS_APP_SLUG placeholder-app-slug
set_secret AUTO_DOCS_APP_PRIVATE_KEY PLACEHOLDER_PRIVATE_KEY

for label in docs:generate docs:skip; do
  if gh label create "$label" --repo "$repo" \
    --description "Auto-docs workflow: ${label#docs:}" --color 0E8A16 2>/dev/null; then
    echo "Label $label created."
  else
    echo "Label $label already exists; left as it is."
  fi
done
