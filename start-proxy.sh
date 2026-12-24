#!/usr/bin/env bash
# AgArmor · Silently ensure local divert proxy is running (equivalent to start-proxy.ps1; manual fallback when launchd is not used)
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] && [ -f "$CLI" ] || exit 0

ST="$("$NODE_BIN" "$CLI" divert status --json 2>/dev/null || true)"
case "$ST" in
  *'"listening": true'*|*'"listening":true'*) exit 0 ;;
esac

mkdir -p "$KIT/logs"
echo "$(date '+%Y-%m-%dT%H:%M:%S') divert proxy not running, restarting" >>"$KIT/logs/autostart.log"
"$NODE_BIN" "$CLI" divert start >>"$KIT/logs/autostart.log" 2>&1
