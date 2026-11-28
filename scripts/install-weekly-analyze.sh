#!/usr/bin/env bash
# Install (or remove with --uninstall) a scheduler that runs
# scripts/weekly-analyze.sh every Sunday at 09:00 local time.
#
#   macOS:  launchd user agent. Logs: ~/Library/Logs/hubhelper-weekly.log
#   Linux:  systemd user timer + service. Logs: journalctl --user -u hubhelper-weekly.service
#
# On both platforms the job runs through a login shell so a GH_TOKEN exported
# in ~/.zprofile / ~/.bashrc / ~/.profile is available.

set -euo pipefail

LABEL="com.hubhelper.weekly-analyze"
UNIT="hubhelper-weekly"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REPO_DIR/scripts/weekly-analyze.sh"

die() { echo "error: $*" >&2; exit 1; }

platform_launchd_install() {
  local plist log
  plist="$HOME/Library/LaunchAgents/$LABEL.plist"
  log="$HOME/Library/Logs/hubhelper-weekly.log"

  mkdir -p "$(dirname "$plist")" "$(dirname "$log")"

  cat >"$plist" <<EOF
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
  <string>$log</string>
  <key>StandardErrorPath</key>
  <string>$log</string>
</dict>
</plist>
EOF

  launchctl bootout "gui/$(id -u)" "$plist" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$plist"

  echo "Installed $LABEL (Sundays 09:00). Logs: $log"
  echo "Run now:   launchctl kickstart gui/$(id -u)/$LABEL"
  echo "Uninstall: $0 --uninstall"
}

platform_launchd_uninstall() {
  local plist="$HOME/Library/LaunchAgents/$LABEL.plist"
  launchctl bootout "gui/$(id -u)" "$plist" 2>/dev/null || true
  rm -f "$plist"
  echo "Removed $LABEL"
}

platform_systemd_install() {
  local unit_dir service_file timer_file login_shell
  unit_dir="$HOME/.config/systemd/user"
  service_file="$unit_dir/$UNIT.service"
  timer_file="$unit_dir/$UNIT.timer"
  login_shell="${SHELL:-/bin/bash}"

  if ! command -v systemctl >/dev/null 2>&1; then
    cat >&2 <<EOF
systemctl not found. Falling back to a manual cron entry — add this to your crontab:

  0 9 * * 0 cd $REPO_DIR && ./scripts/weekly-analyze.sh >> \$HOME/.local/state/hubhelper/weekly.log 2>&1
EOF
    exit 1
  fi

  mkdir -p "$unit_dir"

  cat >"$service_file" <<EOF
[Unit]
Description=HubHelper weekly security analysis
Documentation=https://github.com/sdh100shaun/HubHelper

[Service]
Type=oneshot
WorkingDirectory=$REPO_DIR
# Login shell picks up GH_TOKEN / nvm from the user's profile.
ExecStart=$login_shell -lc '$SCRIPT'
EOF

  cat >"$timer_file" <<EOF
[Unit]
Description=Run HubHelper weekly security analysis on Sundays 09:00
Documentation=https://github.com/sdh100shaun/HubHelper

[Timer]
OnCalendar=Sun 09:00
Persistent=true
Unit=$UNIT.service

[Install]
WantedBy=timers.target
EOF

  if ! systemctl --user daemon-reload 2>/dev/null; then
    cat >&2 <<EOF
systemctl --user failed — is a user session bus available?
On headless servers you may need: loginctl enable-linger \$USER
Wrote unit files to $unit_dir — enable manually once your session is ready.
EOF
    exit 1
  fi
  systemctl --user enable --now "$UNIT.timer"

  echo "Installed $UNIT.timer (Sundays 09:00)."
  echo "Logs:      journalctl --user -u $UNIT.service"
  echo "Status:    systemctl --user list-timers | grep $UNIT"
  echo "Run now:   systemctl --user start $UNIT.service"
  echo "Uninstall: $0 --uninstall"
}

platform_systemd_uninstall() {
  local unit_dir service_file timer_file
  unit_dir="$HOME/.config/systemd/user"
  service_file="$unit_dir/$UNIT.service"
  timer_file="$unit_dir/$UNIT.timer"

  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user disable --now "$UNIT.timer" 2>/dev/null || true
  fi
  rm -f "$service_file" "$timer_file"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload 2>/dev/null || true
  fi
  echo "Removed $UNIT.timer and $UNIT.service"
}

ACTION="install"
if [ "${1:-}" = "--uninstall" ]; then
  ACTION="uninstall"
fi

[ -x "$SCRIPT" ] || chmod +x "$SCRIPT"

case "$(uname -s)" in
  Darwin)
    if [ "$ACTION" = "install" ]; then platform_launchd_install; else platform_launchd_uninstall; fi
    ;;
  Linux)
    if [ "$ACTION" = "install" ]; then platform_systemd_install; else platform_systemd_uninstall; fi
    ;;
  *)
    die "Unsupported platform: $(uname -s). Supported: Darwin (launchd), Linux (systemd)."
    ;;
esac
