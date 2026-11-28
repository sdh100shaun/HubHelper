#!/usr/bin/env bash
# Install (or remove with --uninstall) a launchd agent that runs
# scripts/weekly-analyze.sh every Sunday at 09:00 local time.
#
# The job runs through a login zsh so GH_TOKEN exported in ~/.zprofile or
# ~/.zshenv is available. Logs: ~/Library/Logs/hubhelper-weekly.log

set -euo pipefail

LABEL="com.hubhelper.weekly-analyze"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_DIR/scripts/weekly-analyze.sh"
LOG="$HOME/Library/Logs/hubhelper-weekly.log"

if [ "${1:-}" = "--uninstall" ]; then
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed $LABEL"
  exit 0
fi

chmod +x "$SCRIPT"
mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>'$SCRIPT'</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Weekday</key>
    <integer>0</integer>
    <key>Hour</key>
    <integer>9</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>$LOG</string>
  <key>StandardErrorPath</key>
  <string>$LOG</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "Installed $LABEL (Sundays 09:00). Logs: $LOG"
echo "Run now:   launchctl kickstart gui/$(id -u)/$LABEL"
echo "Uninstall: $0 --uninstall"
