#!/usr/bin/env bash
# Run a HubHelper `analyze` and save dated JSON/HTML reports.
# Intended to be run weekly by launchd (see scripts/install-weekly-analyze.sh).
#
# Configuration (environment variables, all optional except a token):
#   GH_TOKEN / GITHUB_TOKEN  GitHub token (GH_TOKEN is mapped to GITHUB_TOKEN)
#   HUBHELPER_ORG            Organisation to analyse (default: dvsa)
#   HUBHELPER_DAYS           Look-back window in days (default: 7)
#   HUBHELPER_AI             "true" to enable AI insights (default: true)
#   HUBHELPER_AI_MODEL       Copilot model ID (default: auto, Copilot picks one)
#   HUBHELPER_REPORT_DIR     Output directory (default: <repo>/reports/weekly)

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORG="${HUBHELPER_ORG:-dvsa}"
DAYS="${HUBHELPER_DAYS:-7}"
AI="${HUBHELPER_AI:-true}"
REPORT_ROOT="${HUBHELPER_REPORT_DIR:-$REPO_DIR/reports/weekly}"
STAMP="$(date +%Y-%m-%d)"
OUT_DIR="$REPORT_ROOT/$STAMP"

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }

# Schedulers (launchd, systemd user timers) start with a minimal environment.
# On macOS, prepend Homebrew paths; on Linux, rely on the user's existing PATH
# plus nvm (loaded below).
case "$(uname -s)" in
  Darwin) export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" ;;
esac
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ -s "$NVM_DIR/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh" --no-use
  nvm use --silent 24 >/dev/null || { log "ERROR: Node 24 not installed (nvm install 24)"; exit 1; }
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  log "ERROR: Node.js 24+ required, found $(node -v)"
  exit 1
fi

# HubHelper reads GITHUB_TOKEN; accept GH_TOKEN, falling back to the gh CLI login.
if [ -z "${GITHUB_TOKEN:-}" ]; then
  if [ -n "${GH_TOKEN:-}" ]; then
    export GITHUB_TOKEN="$GH_TOKEN"
  elif command -v gh >/dev/null 2>&1 && GITHUB_TOKEN="$(gh auth token 2>/dev/null)"; then
    export GITHUB_TOKEN
  else
    log "ERROR: no token found. Set GH_TOKEN or GITHUB_TOKEN."
    exit 1
  fi
fi

cd "$REPO_DIR"

if [ ! -f dist/index.js ]; then
  log "dist/ missing, building HubHelper"
  npm run build --silent
fi

mkdir -p "$OUT_DIR"

# HubHelper only writes inside its working directory (path-traversal guard) and
# resolves policies relative to it, so stage reports in the repo then move them.
STAGE_DIR="reports/.weekly-staging-$$"
mkdir -p "$STAGE_DIR"
trap 'rm -rf "$REPO_DIR/$STAGE_DIR"' EXIT

ARGS=(analyze --org "$ORG" --days "$DAYS"
  --json "$STAGE_DIR/analysis.json"
  --html "$STAGE_DIR/analysis.html"
  --markdown "$STAGE_DIR/analysis.md")
if [ "$AI" = "true" ]; then
  ARGS+=(--ai-summary --ai-model "${HUBHELPER_AI_MODEL:-auto}")
else
  ARGS+=(--no-ai)
fi

log "Analysing $ORG (last $DAYS days) -> $OUT_DIR"
START=$SECONDS
node dist/index.js "${ARGS[@]}" 2>&1 | tee "$OUT_DIR/console.log"

for report in analysis.json analysis.html analysis.md; do
  if [ ! -s "$STAGE_DIR/$report" ]; then
    log "ERROR: $report was not written; see $OUT_DIR/console.log"
    exit 1
  fi
  mv "$STAGE_DIR/$report" "$OUT_DIR/$report"
done

log "Done in $((SECONDS - START))s"
