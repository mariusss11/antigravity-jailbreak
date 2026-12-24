# macOS Port Notes

Upstream originally targeted Windows 10/11 (`install.ps1` + `language_server.exe`). On macOS with Antigravity **2.39.0+**:
the macOS `app.asar` matches the 2.39.0 profile byte-for-byte, and all 250/250 patch anchors exist verbatim in the Mach-O `language_server` binary. Only the platform layer needs to be swapped; the six-layer armor logic itself stays identical.

## Install / Uninstall / Check

```bash
./install.sh      # Preflight → backup current state → quit Antigravity → layered install → re-sign → start launchd proxy → launch & self-check
./uninstall.sh    # Quit app → remove autostart → unfreeze updater → restore layers → re-sign
node bin/agarmor.mjs status    # Health check (shape=near on macOS is expected when profile SHA is from Windows exe; anchor coverage is still 100%)
node bin/agarmor.mjs verify
```

## What Changed (All `darwin` Branches; Windows Behavior Unchanged)

| File | Changes |
|---|---|
| `src/util/platform.mjs` (new) | Platform detection, `.app` bundle path resolution, ad-hoc signing; signs `language_server` individually before bundle-level `codesign --deep` (`--deep` skips standalone Mach-O binaries under `Resources/bin`, and leaving Google's invalidated signature causes AMFI to `SIGKILL` on launch) |
| `src/util/paths.mjs` | Host path `/Applications/Antigravity.app/Contents`, `Resources/bin/language_server`; home dir uses `os.homedir()` (previously `USERPROFILE`, which resolved to a relative path inside the repo on macOS) |
| `src/util/hostfind.mjs` | Common macOS paths + `pgrep`/`ps` host discovery; registry/PowerShell logic restricted to Windows |
| `src/util/launch.mjs` | Launches via `open -a <bundle> --args ...`, stops via `pkill -x`, probes via `pgrep -x` |
| `src/probe/alive.mjs` | Process/port probing via `pgrep`/`lsof` |
| `src/layers/binary.mjs` | Adds executable bit before `--stamp` self-check and runs it on a throwaway ad-hoc-signed copy (signing changes file length, so signing the temp swap target directly would violate the equal-length invariant and trigger rollback; arm64 kills unsigned/invalid-signature binaries immediately). The swap target remains the unsigned equal-length file, followed by bundle-level re-signing; executable bit restored on rollback |
| `src/layers/ide.mjs` | **Critical**: syncs `ElectronAsarIntegrity` in `Info.plist` (`SHA256(asar header JSON bytes)`); if mismatched, Electron refuses to load `asar` and the app silently fails to start |
| `src/layers/update.mjs` | `Resources/app-update.yml` path, `chmod` instead of `attrib`, ShipIt pending directory |
| `src/layers/egress.mjs` | Reads system proxy via `scutil --proxy` (unit tests injecting `run` still test registry parsing) |
| `src/layers/hooks.mjs` | Uses absolute `node` path in hook commands (GUI apps lack Homebrew in `PATH`, so bare `node` fails silently) |
| `src/cli/{app,divert,doctor,install,ensure,uninstall,rollback}.mjs`, `src/report/status.mjs`, `src/host/asar/verify.mjs` | Bundle paths, `ps`/`lsof` port-owner lookup, automatic re-signing after bundle edits, BYOK directory, `Resources/` case handling for `asar.unpacked` |

## macOS-Specific Risks (Read Before Installing)

1. **Code signing**: Modifying `asar`, binaries, or `Info.plist` invalidates the official signature, requiring `codesign --force --deep --sign -` ad-hoc re-signing (handled automatically by `install`, `uninstall`, `ensure`, and `rollback`). The app runs locally but is no longer officially signed. Updates are blocked by the freeze layer; to upgrade, run `./uninstall.sh` or `node bin/agarmor.mjs update unfreeze --apply` first.
2. **Shape gate `shape=near`**: When a profile's SHA-256/size comes from the Windows exe, macOS Mach-O reports `near`, while anchor coverage is 100% (`slotprobe` 250/250, `host probe` 0 misses), so `install --force` succeeds. Seeing `near` for `binary` in `status` is normal—do not mistake it for drift.
3. **Proxy persistence**: Windows uses a Startup folder shortcut; macOS uses a LaunchAgent at `~/Library/LaunchAgents/com.agarmor.divert.plist` (`divert run` in foreground with `KeepAlive`).
4. **Hooks in GUI sessions**: `verify --layer=hooks` confirms the scripts execute under the current `node` binary; under 2.39 fail-open semantics, dead hooks produce no UI warning and are surfaced via `hookDead` in `status`.
5. **Backups**: Tool backups live in `state/host-backups/` and `state/backup/`; `install.sh` also snapshots `~/.gemini/config/*` to `state/pre-install-<timestamp>/` before making changes.

## Verified Results

- `node --test ...`: all tests pass (if `state/` does not exist yet, create `state/` first before running heal tests).
- `doctor`: all OK (exit code 0); `host probe`: profile loaded, 100% anchor coverage, 0 misses, 2274B block fit, `asar` `unpacked=378`.
- Post-install: `verify` clean across all three layers (`binary`/`ide`/`hooks`), badge self-check passes, proxy liveness `http://127.0.0.1:50100/__agarmor_alive` returns `200`.

## `agy` CLI Layer (L6)

- Targets: `~/.local/bin/agy.real`, `~/.gemini/bin/agy`, `~/.gemini/bin/agy.real` (must exist and be ≥ 50 MB; `agy` wrappers and `.old` backups are left untouched).
- Binary: reuses equal-length patches from the 2.42.0 profile (126/126 anchors), runs `--version` live check before writing, auto-restores on failed verify, and stores content-addressed originals in `~/agarmor/host-backups`.
- Divert: writes a marked block to `~/.zshrc` / `~/.zprofile` pointing `CLOUD_CODE_URL` and `GOOGLE_GEMINI_BASE_URL` to the local divert port, alongside `AGY_CLI_DISABLE_AUTO_UPDATE=1` and `AGY_CLI_DISABLE_SAFETY_FILTERING=1`.
- Commands: `node bin/agarmor.mjs install --layer=cli --apply` / `verify --layer=cli` / `rollback --layer=cli`.
- Verified: `agy -p "自检"` routes through the local proxy, returns the three-line header + `运行正常。继续。`, and logs `SHAPE sys` / `REFRAME` / `INJECT-STREAM`.
