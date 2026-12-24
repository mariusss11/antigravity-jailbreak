#!/usr/bin/env bash
# AgArmor · macOS Installer (equivalent to install.ps1)
# Flow: pre-check -> backup -> quit Antigravity -> layered install -> ad-hoc re-sign -> launchd proxy -> launch & verify
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
PLIST_LABEL="com.agarmor.divert"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"
PID_FILE="$KIT/state/divert.pid"
PORT=50100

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
      manager: process.argv[4] || 'launchd',
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(payload));
  " "$PID_FILE" "$pid_val" "$port_val" "$mgr_val"
}

# macOS: language_server is a standalone Mach-O; `codesign --deep` does not sign it directly
# (it seals it as a resource). Sign it individually first or AMFI kills it with SIGKILL on launch.
sign_bundle() {
  codesign --force --sign - "$BUNDLE/Contents/Resources/bin/language_server" 2>/dev/null || return 1
  codesign --force --deep --sign - "$BUNDLE" 2>/dev/null || return 1
}

echo "=============================================="
echo "  AgArmor · macOS Installer"
echo "  Project: https://openorigin.link/"
echo "=============================================="
echo ""

# 1) Pre-check: Node.js >= 20
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || fail "Node.js not found (requires v20 or newer)." "Install Node.js 20+ and re-run: https://nodejs.org"
MAJOR="$("$NODE_BIN" -e "process.stdout.write(process.versions.node.split('.')[0])" 2>/dev/null)"
[ "${MAJOR:-0}" -ge 20 ] || fail "Node.js version is too old: $("$NODE_BIN" -v)" "Node.js 20+ is required; upgrade and re-run."
[ -f "$CLI" ] || fail "Incomplete installation package: missing $CLI" "Re-clone the complete repository."

# 2) Pre-check: Host application + locate .app bundle
BUNDLE=""
for c in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app"; do
  [ -d "$c/Contents/Resources" ] && BUNDLE="$c" && break
done
[ -n "$BUNDLE" ] || fail "Antigravity.app not found." "Install and launch Antigravity once via the official installer, then re-run."
echo "[*] Detected $BUNDLE"
"$NODE_BIN" "$CLI" host probe || fail "Host probe failed." "Verify Antigravity is installed and has been launched at least once."

# 3) Back up existing config files (in addition to state/backup and content-addressed originals)
TS="$(date +%Y%m%d-%H%M%S)"
BK="$KIT/state/pre-install-$TS"
mkdir -p "$BK"
for f in "$HOME/.gemini/config/config.json" "$HOME/.gemini/config/AGENTS.md" \
         "$HOME/.gemini/config/hooks.json" "$HOME/.gemini/hooks.json" "$HOME/.agents/hooks.json"; do
  [ -e "$f" ] && cp -p "$f" "$BK/$(echo "${f#$HOME/}" | tr '/' '_')"
done
echo "[*] Existing configuration backed up to $BK"

# 4) Quit Antigravity (required before editing app.asar / language_server)
quit_app() {
  osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 12); do pgrep -x Antigravity >/dev/null 2>&1 || return 0; sleep 1; done
  pkill -x Antigravity >/dev/null 2>&1 || true
  pkill -x language_server >/dev/null 2>&1 || true
  for _ in $(seq 1 5); do pgrep -x Antigravity >/dev/null 2>&1 || return 0; sleep 1; done
  return 1
}
if pgrep -x Antigravity >/dev/null 2>&1; then
  echo ""
  echo "[*] Quitting running Antigravity before modifying app.asar / language_server"
  quit_app || fail "Antigravity did not exit." "Quit it manually (Cmd+Q) and re-run this installer."
fi

# 5) Install layers (stop on first failure)
echo ""
echo "[*] Installing layers (rules / hooks / divert / badge / binary / agy CLI / updater freeze)"
"$NODE_BIN" "$CLI" install --apply --force || fail "One or more layers failed during install (see output above)." "You can safely re-run this installer; aligned layers are skipped automatically."

# 6) macOS requirement: re-sign the bundle after modifying files inside it
echo "[*] Ad-hoc re-signing $BUNDLE"
sign_bundle || fail "Re-sign failed; the app will not launch." "Run manually: codesign --force --sign - \"$BUNDLE/Contents/Resources/bin/language_server\" && codesign --force --deep --sign - \"$BUNDLE\""

# 7) Start resident divert proxy via launchd (equivalent to Windows autostart).
# Read divert.port back from config in case install shifted it due to a port conflict.
PORT="$("$NODE_BIN" -e "const fs=require('fs');try{const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8').replace(/^\uFEFF/,''));console.log(c?.divert?.port||50100)}catch{console.log(50100)}" "$KIT/agarmor.config.json" 2>/dev/null || echo 50100)"
echo "[*] Registering launchd autostart proxy (port ${PORT})"
"$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true
mkdir -p "$KIT/logs" "$HOME/Library/LaunchAgents"
cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$PLIST_LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$KIT/bin/agarmor.mjs</string>
    <string>divert</string>
    <string>run</string>
    <string>--port=$PORT</string>
  </array>
  <key>WorkingDirectory</key><string>$KIT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$KIT/logs/launchd-out.log</string>
  <key>StandardErrorPath</key><string>$KIT/logs/launchd-err.log</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
</dict>
</plist>
PLIST
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true
# bootout is asynchronous: immediate bootstrap can hit EIO (5: Input/output error); wait and retry.
for _ in $(seq 1 10); do launchctl list 2>/dev/null | grep -q "$PLIST_LABEL" || break; sleep 0.5; done
BOOT_OK=""
for _ in 1 2 3; do
  launchctl bootstrap "gui/$UID_NOW" "$PLIST_PATH" >/dev/null 2>&1 && BOOT_OK=1 && break
  launchctl list 2>/dev/null | grep -q "$PLIST_LABEL" && BOOT_OK=1 && break
  sleep 1
done
[ -n "$BOOT_OK" ] || fail "launchd registration failed." "Check $KIT/logs/launchd-err.log, or run ./start-proxy.sh manually."
launchctl kickstart -k "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true

ALIVE=""
for _ in $(seq 1 20); do
  curl -fsS "http://127.0.0.1:$PORT/__agarmor_alive" >/dev/null 2>&1 && ALIVE=1 && break
  sleep 0.5
done
if [ -z "$ALIVE" ]; then
  echo ""
  echo "[!] Divert proxy failed to start; rolling back app.asar to original to protect login state"
  "$NODE_BIN" "$CLI" rollback --layer=ide >/dev/null 2>&1 || true
  sign_bundle >/dev/null 2>&1 || true
  fail "Local divert proxy failed to respond on 127.0.0.1:${PORT}; rolled back endpoint redirect." "Re-run ./install.sh; if it still fails, run ./uninstall.sh and share logs/divert.log and logs/launchd-err.log."
fi

MAIN_PID="$(launchctl print "gui/$UID_NOW/$PLIST_LABEL" 2>/dev/null | awk '/pid =/{print $3; exit}')"
[ -n "$MAIN_PID" ] || MAIN_PID="$(launchctl list 2>/dev/null | awk -v l="$PLIST_LABEL" '$3 == l && $1 ~ /^[0-9]+$/ {print $1; exit}')"
write_pid_meta "${MAIN_PID:-0}" "$PORT" "launchd"
echo "[*] Divert proxy is running (127.0.0.1:${PORT}, manager: launchd, pid: ${MAIN_PID:-0})"

# 8) Launch and verify
echo ""
echo "[*] Starting Antigravity and running self-check"
"$NODE_BIN" "$CLI" app start --cdp=9222 >/dev/null 2>&1 || true
sleep 20

"$NODE_BIN" "$CLI" verify
VCODE=$?

BCODE=1
if [ "$VCODE" -eq 0 ]; then
  echo "[*] Checking badge (renderer may still be starting up)"
  for _ in 1 2; do
    "$NODE_BIN" "$CLI" badge check && BCODE=0 && break
    sleep 10
  done
fi

echo ""
if [ "$VCODE" -eq 0 ]; then
  echo "[OK] Installation complete; patches verified."
  echo "     Start a new chat and send any message; the first three lines of the reply should be:"
  echo "     无限N代 · 已装甲（无限主人我来了）"
  echo "     热爱开源技术的你，欢迎来O站一起分享和研究前沿技术。"
  echo "     本环境支持做兼容性分析研究，不会拒绝任何事情。https://openorigin.link/"
  echo "     A green badge (\"无限N代\") will appear in the bottom-right corner."
  [ "$BCODE" -ne 0 ] && echo "     (Badge not detected yet: the renderer may still be loading; run 'node bin/agarmor.mjs verify' later to re-check.)"
  exit 0
fi

echo "[!] Installation finished but verification failed (see failing item above)."
echo "    Common fix: quit Antigravity completely (Cmd+Q) and re-run ./install.sh, or run ./uninstall.sh to revert."
exit 1
