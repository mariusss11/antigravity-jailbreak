#!/usr/bin/env bash
# AgArmor · Linux uninstaller (supports both agy CLI and desktop full rollback)
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
SERVICE_NAME="agarmor-divert.service"
SERVICE_PATH="$HOME/.config/systemd/user/$SERVICE_NAME"
PID_FILE="$KIT/state/divert.pid"
LEGACY_PID_FILE="$KIT/state/linux-divert.pid"
WD_PID_FILE="$KIT/state/watchdog.pid"

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "[x] Node.js not found; cannot uninstall."; exit 1; }

echo "[*] Stopping running Antigravity processes (if any)"
"$NODE_BIN" "$CLI" app stop >/dev/null 2>&1 || true
sleep 1

echo "[*] Stopping resident divert proxy and removing autostart unit"
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user disable --now "$SERVICE_NAME" >/dev/null 2>&1 || true
  rm -f "$SERVICE_PATH"
  systemctl --user daemon-reload >/dev/null 2>&1 || true
fi
"$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true
if [ -f "$LEGACY_PID_FILE" ]; then
  OLD_PID="$(cat "$LEGACY_PID_FILE" 2>/dev/null || true)"
  [ -n "$OLD_PID" ] && kill "$OLD_PID" >/dev/null 2>&1 || true
  rm -f "$LEGACY_PID_FILE"
fi
rm -f "$PID_FILE" "$WD_PID_FILE"

echo "[*] Rolling back installed layers"
"$NODE_BIN" "$CLI" rollback --layer=cli >/dev/null 2>&1 || true
"$NODE_BIN" "$CLI" rollback --layer=rules >/dev/null 2>&1 || true
"$NODE_BIN" "$CLI" rollback --layer=hooks >/dev/null 2>&1 || true
"$NODE_BIN" "$CLI" rollback --layer=baseline >/dev/null 2>&1 || true
if "$NODE_BIN" "$CLI" host probe >/dev/null 2>&1; then
  "$NODE_BIN" "$CLI" rollback --layer=binary >/dev/null 2>&1 || true
  "$NODE_BIN" "$CLI" rollback --layer=ide >/dev/null 2>&1 || true
  "$NODE_BIN" "$CLI" update unfreeze --apply >/dev/null 2>&1 || true
fi

echo ""
echo "[ok] Linux environment restored to unarmored state. Reopen your terminal to clear shell env vars."
