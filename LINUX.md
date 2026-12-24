# Linux Support Guide (`agy` CLI + Linux Desktop)

Addresses Issue #18 (`agy` CLI and desktop support on Linux). This port leaves all existing Windows and macOS behavior untouched, adding only `process.platform === 'linux'` branches and one-click Linux install/uninstall scripts.

## Quick Install / Uninstall

### A. Headless Linux Server / `agy` CLI Only (Recommended)

```bash
chmod +x install-linux.sh uninstall-linux.sh
./install-linux.sh --cli-only
source ~/.bashrc   # or source ~/.zshrc
agy -p "自检"
```

Install steps:
1. Installs L0 baseline, L1 rules, L2 hooks, and L6 `agy` CLI (auto-discovers ELF binaries such as `~/.local/bin/agy.real` and `~/.gemini/bin/agy`, applies equal-length adjudicator patches, runs a `--version` live check before writing, and appends `CLOUD_CODE_URL` / `GOOGLE_GEMINI_BASE_URL` / `AGY_CLI_DISABLE_AUTO_UPDATE=1` to your shell rc file).
2. Automatically prefers registering a `systemd --user` persistent service (`~/.config/systemd/user/agarmor-divert.service`); in Docker containers or WSL without systemd, gracefully falls back to a background `nohup` process (PID recorded in `state/linux-divert.pid`).
3. Verifies proxy readiness via `http://127.0.0.1:<port>/__agarmor_alive`.

### B. Linux Desktop Antigravity

```bash
./install-linux.sh                        # Auto-detects /opt/Antigravity, /usr/share/antigravity, etc.
./install-linux.sh --app=/path/to/app     # Custom extracted directory or AppImage unpack path
```

Uninstall:

```bash
./uninstall-linux.sh
```

## Platform Layer Changes

| File | Changes |
|---|---|
| `src/util/platform.mjs` | Added `IS_LINUX` and `IS_POSIX` constants |
| `src/util/paths.mjs` | Added common Linux host directories, ELF path `resources/bin/language_server`, and `detectHost` checks |
| `src/util/hostfind.mjs` | Added Linux `pgrep` + `/proc/<pid>/exe` process backtracking and common install-path probing |
| `src/layers/egress.mjs` | On Linux, avoids falling through to Windows `reg.exe`; degrades gracefully via `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` → GNOME `gsettings` → direct |
| `src/cli/app.mjs` | Resolves Linux host executable as `antigravity` / `Antigravity` instead of `.exe` |
| `src/probe/alive.mjs` / `src/util/launch.mjs` / `src/cli/divert.mjs` / `src/layers/update.mjs` | Added native Linux support for `ss -ltnp` / `lsof` / `pgrep` / `pkill` / `spawn`, `chmod`, and `/etc/hosts` |
| `install-linux.sh` / `uninstall-linux.sh` / `.gitattributes` | Added Linux install/uninstall scripts supporting `--cli-only` and desktop (`systemd --user` + `nohup` dual mode), and locked `*.sh` to LF via `.gitattributes` |
