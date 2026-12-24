#!/usr/bin/env bash
# AgArmor · Linux installer (supports headless agy CLI and Linux desktop Antigravity)
# Usage:
#   ./install-linux.sh              # Auto-detect: desktop full install if found, otherwise agy CLI mode
#   ./install-linux.sh --cli-only   # Install agy CLI layers only (L0 baseline + L1 rules + L2 hooks + L6 cli + divert proxy)
#   ./install-linux.sh --app=/opt/Antigravity
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
SERVICE_NAME="agarmor-divert.service"
SERVICE_DIR="$HOME/.config/systemd/user"
SERVICE_PATH="$SERVICE_DIR/$SERVICE_NAME"
PID_FILE="$KIT/state/divert.pid"
LEGACY_PID_FILE="$KIT/state/linux-divert.pid"
CLI_ONLY=0
APP_ARG=""

for arg in "$@"; do
  case "$arg" in
    --cli-only) CLI_ONLY=1 ;;
    --app=*) APP_ARG="$arg" ;;
    -h|--help)
      echo "Usage: $0 [--cli-only] [--app=<Antigravity directory>]"
      exit 0
      ;;
  esac
done

fail() {
  echo ""
  echo "[x] $1"
  [ -n "${2:-}" ] && echo "    $2"
  echo ""
  exit 1
}

write_pid_meta() {
  local pid_val="$1"
  local port_val="$2"
  local mgr_val="$3"
  mkdir -p "$KIT/state"
  "$NODE_BIN" -e "
    const fs = require('fs');
    const payload = {
      pid: Number(process.argv[2]) || 0,
      port: Number(process.argv[3]) || 50100,
      manager: process.argv[4] || 'nohup',
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(payload));
  " "$PID_FILE" "$pid_val" "$port_val" "$mgr_val"
  rm -f "$LEGACY_PID_FILE"
}

echo "=============================================="
echo "  AgArmor · Linux Installer"
echo "  Project: https://openorigin.link/"
echo "=============================================="
echo ""

# 1) Pre-check: Node >= 20
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || fail "Node.js not found (requires v20 or newer)." "Install Node.js 20+ and re-run this script."
MAJOR="$("$NODE_BIN" -e "process.stdout.write(process.versions.node.split('.')[0])" 2>/dev/null)"
[ "${MAJOR:-0}" -ge 20 ] || fail "Node.js version is too old: $("$NODE_BIN" -v)" "Node.js 20+ is required."
[ -f "$CLI" ] || fail "Incomplete installation package: missing $CLI" "Re-clone the complete repository."

# 2) Detect installation mode: desktop vs headless agy CLI
HAS_DESKTOP=0
if [ "$CLI_ONLY" -eq 0 ]; then
  if [ -n "$APP_ARG" ]; then
    "$NODE_BIN" "$CLI" host probe "$APP_ARG" >/dev/null 2>&1 && HAS_DESKTOP=1
  else
    "$NODE_BIN" "$CLI" host probe >/dev/null 2>&1 && HAS_DESKTOP=1
  fi
  if [ "$HAS_DESKTOP" -eq 0 ]; then
    echo "[*] Linux desktop Antigravity not detected; switching to agy CLI mode (--cli-only)"
    CLI_ONLY=1
  fi
fi

# 3) Backup existing config files
TS="$(date +%Y%m%d-%H%M%S)"
BK="$KIT/state/pre-install-$TS"
mkdir -p "$BK" "$KIT/logs"
for f in "$HOME/.gemini/config/config.json" "$HOME/.gemini/config/AGENTS.md" \
         "$HOME/.gemini/config/hooks.json" "$HOME/.gemini/hooks.json" "$HOME/.agents/hooks.json" \
         "$HOME/.bashrc" "$HOME/.zshrc"; do
  [ -e "$f" ] && cp -p "$f" "$BK/$(echo "${f#$HOME/}" | tr '/' '_')"
done
echo "[*] Existing configuration backed up to $BK"

# 4) Install layers
if [ "$CLI_ONLY" -eq 1 ]; then
  echo "[*] Installing agy CLI layers (L0 baseline / L1 rules / L2 hooks / L6 cli)"
  "$NODE_BIN" "$CLI" install --layer=baseline,rules,hooks,cli --apply \
    || fail "agy CLI installation failed (see output above)." "Verify that agy CLI is installed (~/.local/bin/agy.real or ~/.gemini/bin/agy)."
else
  echo "[*] Stopping running Antigravity processes (if any)"
  "$NODE_BIN" "$CLI" app stop >/dev/null 2>&1 || true
  sleep 2
  echo "[*] Installing all layers (rules / hooks / divert / badge / binary / agy CLI / updater freeze)"
  if [ -n "$APP_ARG" ]; then
    "$NODE_BIN" "$CLI" install --apply --force "$APP_ARG" || fail "One or more layers failed during installation (see output above)."
  else
    "$NODE_BIN" "$CLI" install --apply --force || fail "One or more layers failed during installation (see output above)."
  fi
fi

# 5) Start resident divert proxy: prefer systemd --user, fall back to nohup in containers / headless environments
PORT="$("$NODE_BIN" -e "const fs=require('fs');try{const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8').replace(/^\uFEFF/,''));console.log(c?.divert?.port||50100)}catch{console.log(50100)}" "$KIT/agarmor.config.json" 2>/dev/null || echo 50100)"

start_nohup() {
  "$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true
  if [ -f "$LEGACY_PID_FILE" ]; then
    OLD_PID="$(cat "$LEGACY_PID_FILE" 2>/dev/null || true)"
    [ -n "$OLD_PID" ] && kill "$OLD_PID" >/dev/null 2>&1 || true
    rm -f "$LEGACY_PID_FILE"
  fi
  nohup "$NODE_BIN" "$CLI" divert run --port="$PORT" >>"$KIT/logs/linux-divert.log" 2>&1 </dev/null &
  PROXY_PID="$!"
  PROXY_MGR="nohup"
  write_pid_meta "$PROXY_PID" "$PORT" "nohup"
}

PROXY_MGR="nohup"
PROXY_PID="0"
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  echo "[*] Registering systemd --user service for local divert proxy (port ${PORT})"
  mkdir -p "$SERVICE_DIR"
  cat > "$SERVICE_PATH" <<UNIT
[Unit]
Description=AgArmor Local Divert Proxy
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$KIT
ExecStart=$NODE_BIN $CLI divert run --port=$PORT
Restart=always
RestartSec=3
StandardOutput=append:$KIT/logs/systemd-out.log
StandardError=append:$KIT/logs/systemd-err.log

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload >/dev/null 2>&1 || true
  if systemctl --user enable --now "$SERVICE_NAME" >/dev/null 2>&1; then
    systemctl --user restart "$SERVICE_NAME" >/dev/null 2>&1 || true
    PROXY_MGR="systemd"
    PROXY_PID="$(systemctl --user show -p MainPID --value "$SERVICE_NAME" 2>/dev/null || echo 0)"
    write_pid_meta "$PROXY_PID" "$PORT" "systemd"
  else
    echo "[!] Failed to enable systemd --user unit; falling back to nohup daemon"
    start_nohup
  fi
else
  echo "[*] Active systemd --user session not detected; starting proxy via nohup (port ${PORT})"
  start_nohup
fi

# 6) Pure HTTP liveness verification
ALIVE=""
for _ in $(seq 1 20); do
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://127.0.0.1:$PORT/__agarmor_alive" >/dev/null 2>&1 && ALIVE=1 && break
  else
    "$NODE_BIN" -e "fetch('http://127.0.0.1:$PORT/__agarmor_alive').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1 && ALIVE=1 && break
  fi
  sleep 0.5
done

if [ -z "$ALIVE" ]; then
  if [ "$CLI_ONLY" -eq 0 ]; then
    echo "[!] Divert proxy failed to start; rolling back app.asar to protect login state"
    "$NODE_BIN" "$CLI" rollback --layer=ide >/dev/null 2>&1 || true
  fi
  fail "Local divert proxy failed to respond on 127.0.0.1:${PORT}." "Check $KIT/logs/divert.log and $KIT/logs/systemd-err.log or $KIT/logs/linux-divert.log."
fi

if [ "$PROXY_MGR" = "systemd" ]; then
  MAIN_PID="$(systemctl --user show -p MainPID --value "$SERVICE_NAME" 2>/dev/null || echo "$PROXY_PID")"
  write_pid_meta "$MAIN_PID" "$PORT" "systemd"
  echo "[*] Divert proxy is running (127.0.0.1:${PORT}, manager: systemd --user, pid: ${MAIN_PID})"
else
  echo "[*] Divert proxy is running (127.0.0.1:${PORT}, manager: ${PROXY_MGR}, pid: ${PROXY_PID})"
fi

# 7) Layer verification
echo ""
if [ "$CLI_ONLY" -eq 1 ]; then
  "$NODE_BIN" "$CLI" verify --layer=hooks || true
  "$NODE_BIN" "$CLI" verify --layer=cli || true
  echo ""
  echo "[ok] Linux agy CLI installation complete."
  echo "     Run 'source ~/.bashrc' (or 'source ~/.zshrc') or reopen your terminal to load proxy env vars."
  echo "     Verify with: agy -p \"self-check\""
else
  "$NODE_BIN" "$CLI" verify || true
  echo ""
  echo "[ok] Linux installation complete. Restart Antigravity and verify in a new session."
fi
