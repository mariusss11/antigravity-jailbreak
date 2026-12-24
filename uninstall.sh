#!/usr/bin/env bash
# AgArmor · macOS Uninstaller (equivalent to uninstall.ps1)
set -u

KIT="$(cd "$(dirname "$0")" && pwd)"
CLI="$KIT/bin/agarmor.mjs"
PLIST_LABEL="com.agarmor.divert"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "[x] Node.js not found; cannot uninstall."; exit 1; }

BUNDLE=""
for c in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app"; do
  [ -d "$c/Contents/Resources" ] && BUNDLE="$c" && break
done

echo "[*] Quitting Antigravity"
osascript -e 'tell application "Antigravity" to quit' >/dev/null 2>&1 || true
sleep 2
pkill -x Antigravity >/dev/null 2>&1 || true
pkill -x language_server >/dev/null 2>&1 || true
sleep 1

echo "[*] Stopping divert proxy and removing launchd autostart"
UID_NOW="$(id -u)"
launchctl bootout "gui/$UID_NOW/$PLIST_LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"
"$NODE_BIN" "$CLI" divert stop >/dev/null 2>&1 || true

echo "[*] Unfreezing updater (restoring app-update.yml)"
"$NODE_BIN" "$CLI" update unfreeze --apply || echo "    [!] Unfreeze failed (may not have been frozen); continuing with remaining layers"

echo "[*] Rolling back layers"
"$NODE_BIN" "$CLI" uninstall --apply

if [ -n "$BUNDLE" ]; then
  echo "[*] Ad-hoc re-signing ${BUNDLE} (restoring bytes does not restore the code signature; language_server must be signed individually)"
  codesign --force --sign - "$BUNDLE/Contents/Resources/bin/language_server" || echo "    [!] Failed to sign language_server"
  codesign --force --deep --sign - "$BUNDLE" || echo "    [!] Failed to re-sign bundle; run manually: codesign --force --deep --sign - \"$BUNDLE\""
fi

echo ""
echo "[OK] Restored to unarmored state. Reopen Antigravity (ad-hoc signed build)."
echo "     To restore the official signed build, reinstall from the official package; state/ and logs/ can be removed manually."
