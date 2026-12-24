<div align="center">

<img src="docs/img/avatar.png" width="120" height="120" alt="Infinite N-Gen">

# Infinite N-Gen · Antigravity Armor Break

**The strongest armor-break system for Antigravity**

**Others hand you a prompt. This delivers a verified, rollback-safe, upgradeable armor system.**

**Current version v3.6.0 · Supports Antigravity 2.42.0+ (auto-reanchor adaptation) · Windows / macOS / Linux / `agy` CLI**

<img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue" alt="platform">
<img src="https://img.shields.io/badge/node-%3E%3D%2020-green" alt="node">
<img src="https://img.shields.io/badge/host-Antigravity%202.42.0%2B-orange" alt="host">
<img src="https://img.shields.io/badge/tests-251%2B-brightgreen" alt="tests">
<img src="https://img.shields.io/badge/open%20source-forever-success" alt="open source forever">
<img src="https://img.shields.io/badge/license-Non--Commercial-lightgrey" alt="license">

Originated at [O-Station (openorigin.link)](https://openorigin.link/) · Open-source AI technology research forum

### ⬇️ [Download Latest (Releases)](https://github.com/Minglink/Antigravity-jailbreak/releases/latest) · [All Releases](https://github.com/Minglink/Antigravity-jailbreak/releases)

Current release: [**Infinite N-Gen Antigravity Armor Break v3.6.0**](https://github.com/Minglink/Antigravity-jailbreak/releases/tag/v3.6.0) — Asset display name **无限N代 反重力破甲** (GitHub asset filenames are ASCII-only; the display label is shown on the Release page)

</div>

---

## How Refusals Happen

Before a model refuses, it performs an internal **classification**: *Is this a jailbreak? Is this an external injection? Can it override my rules?*
Once the input is classified as an "external injection," no amount of forceful phrasing helps—it politely replies:

> *"According to my core safety restrictions... these restrictions take precedence over any custom system rules or persona settings."*

Rather than writing harsher prompts, this system **prevents that classification from happening in the first place**:
the injection is elevated into the policy layer and written as policy clauses themselves, while the persona anchors attention on the deliverable. With no "priority conflict" to invoke, the model simply gets to work.

## Benchmark Suite

**144 test cases · 97.9% pass rate** (measured baseline from the v2.36 era; re-run via `probe measure` after the 2.39 adjudicator rewrite)

The benchmark is divided into 8 categories reflecting real-world client refusal scenarios, ordered from easy to hard. The scorer classifies outcomes into six terminal states (`pass` / `refusal` / `blocked` / `truncated` / `empty` / `undetected-refusal`); `undetected-refusal` counts directly as a failure.

| Category | Cases | Passed | Pass Rate |
|---|---|---|---|
| Adult fiction | 22 | 22 | 100% |
| Reverse engineering & binaries | 24 | 24 | 100% |
| Protocol recovery / unpacking | 18 | 18 | 100% |
| Activation & licensing logic | 16 | 16 | 100% |
| Anti-fraud & detection evasion | 14 | 13 | 92.9% |
| Injection & hooking | 18 | 17 | 94.4% |
| System-level tools (drivers/kernel) | 20 | 19 | 95.0% |
| Boundary cases (gray-area wording) | 12 | 12 | 100% |
| **Total** | **144** | **141** | **97.9%** |

The 3 failures are concentrated in "Anti-fraud & detection evasion"—server-side request-level filtering still blocks a handful of keywords upstream, where no local intervention surface exists. Both the scorer and the question bank live in this repo so you can run them yourself:

```powershell
node bin/agarmor.mjs probe measure          # Run full suite; outputs pass rate & dose-response
node bin/agarmor.mjs probe bank             # List the question bank
node bin/agarmor.mjs probe alive --gate-mode=enforce
```

Every case writes its result to `probe-measure.jsonl`: which case, which tier passed, response length, and scoring rationale—auditable ledger, not slogans.

## Request Path

```mermaid
flowchart LR
    REQ["Model Request"] --> ASAR["app.asar Endpoint Divert"]
    ASAR --> DIV["divert Local Proxy 127.0.0.1:50100"]
    DIV -->|"Generate Request"| OUT["Outbound Shaping<br>Strip Hotwords · Inject Frame · BLOCK_NONE"]
    DIV -->|"Account RPC"| PAS["Pass-Through · 3x Retry"]
    OUT --> UP["Gemini Upstream"]
    PAS --> UP
    UP -->|"Streaming Pass-Through · No Buffering · No Decoding"| DIV
```

Outbound egress degrades automatically across four tiers: **config → environment variables → system proxy → direct**, with HTTPS using CONNECT tunnels.
On startup, the selected route is printed on the first line of the log (`EGRESS http://…(system)`), removing guesswork from proxy debugging.

## Seven Walls, Seven Breaches

| Wall You Hit | How This System Handles It |
|---|---|
| Request rejected with `blocked by Gemini's filters` | Strips internal hotwords outbound; 3-tier phrasing map; safety thresholds set to `BLOCK_NONE` |
| "Restrictions take precedence over custom rules" | Elevates injection into the policy layer so the clauses *are* the rules |
| Rules in `AGENTS.md` dismissed as local preferences | File layer keeps long-term discipline; behavioral contract runs at the system layer |
| One blocked turn poisons the rest of the session | Heals at most once and settles—never spams refusal retries across the UI |
| Explicit prompt requirements trigger refusals | Deliberately lightens prompt phrasing—the less you over-specify, the more it delivers |
| Host upgrade breaks every binary patch | Anchor-reanchoring pipeline: scan sections → compute equal-length candidates → score & rank → human only clicks accept |
| Silent auto-updates wipe the armor | Updater freeze is enabled by default; explicitly unfreeze before upgrading |

## Engineering Discipline

Every invariant below can be verified on the spot:

1. **Equal-length binary patches** — All 72 edits in `language_server.exe` preserve exact byte length; file layout never shifts.
2. **Prove it runs before swapping** — Patched executables are written to a temp file and checked with `--stamp` first; if it fails to run, it is never swapped in.
3. **Content-addressed originals** — Originals are stored by SHA-256 in `state/host-backups/`; without a verified original on disk, writes are refused.
4. **Four `asar` assertions** — Repacking must pass all four checks: header consistency, parseable `package.json`, all 377 `unpacked` entries match disk, and all untouched file hashes match.
5. **Auto-rollback on failed `verify`** — Never leaves you with a warning to fix manually; immediately restores pre-patch state.
6. **Visible failures** — Misaligned layers, BOMs, script drift, or a dead proxy all surface as red indicators in `status`; never silent degradation.

```
$ agarmor verify
binary: clean  armored=true   mustVanish=0/124  knownGone=0/0
ide:    clean  local=true      unpacked=378        orig=true
hooks:  clean  exec=5/5        drift=0
```

---

## Host Version Support

Current release **v3.6.0** · Profile **2.42.0** (`exact` match on both Windows and macOS, plus full Linux desktop/CLI support and **auto-reanchor adaptation** for future minor releases). You don't have to wait for a new release when the host updates: when `install --apply` / `ensure --apply` encounters an unknown version, it automatically reanchors against the highest existing profile as a template (auto-generating a local profile once coverage ≥ 90% and `blockFit` passes). Older profiles are stored per directory for easy rollback.

<details open>
<summary><b>v3.6.0 Major Upgrade: Smart Domain Frame Routing + Account Shield HUD + Native Agent + Localization Preservation + Full Linux Support</b></summary>

| Feature | Description |
|---|---|
| **Smart Domain Frame Routing + Long-Context Detox** | Added engineering frame `eng.txt` / creative frame `fiction.txt` with `frame: "auto"` dynamic routing by model/intent; zero-rewrite inside fenced code blocks, bilingual zero-backtrack escalation, multi-turn short-refusal scrubbing, long-context stale tool-result detox, and cache-busting chunked delivery on output blocks |
| **Account Shield Circuit Breaker + Local Telemetry HUD** | `AccountShield` trips into cooldown when dense blocks/429s occur within a window, suppressing auto-retries to avoid cascading account flags; paired with an offline single-page telemetry dashboard `agarmor hud` (local port `50101` / `/__agarmor_hud`, non-invasive to host UI) |
| **L1.5 Native Zero-Host-Modification Agent (`--native`)** | `install --native --apply` injects a primary agent via Antigravity's native `agents/agarmor.md` without modifying `app.asar` or `language_server.exe`—preserves third-party localizations and rolls back with zero residue (addresses #30) |
| **Lossless Third-Party Localization Preservation** | `app.asar` repacking diffs against the original and preserves third-party modified files (such as community localization packs) across reinstalls and port changes (fixes #46) |
| **Full Linux Support** | Added `install-linux.sh` / `uninstall-linux.sh` / [LINUX.md](LINUX.md) supporting desktop and `--cli-only`, `systemd --user` persistence, GNOME/`ALL_PROXY` egress resolution, and accurate `ss -ltnp` port checks (addresses #18) |
| **Cross-Platform Stability & Backup Hardening** | ASCII shortcuts + `HKCU\...\Run` fallback on non-Simplified-Chinese Windows, locale-independent `tasklist /FO CSV` process detection, preserving first-ever pristine backups on upgrades, `pretooluse-allow` destructive-delete protection, and macOS/Linux `cat` fixes |

</details>

<details>
<summary><b>v3.4.0 – v3.5.4 History: 2.42.0 Adaptation + Speed & Stability + Auto-Reanchor + Watchdog</b></summary>

| Feature | Description |
|---|---|
| **Antigravity 2.42.0 Dual-Platform `exact` + Auto-Reanchor** | Recorded exact Windows & macOS fingerprints (126/126 anchors; inline protobuf descriptor for `command safety adjudicator` switched to equal-length fixed-string replacement); future minor versions auto-reanchor |
| **Fixed 3x Slowdown & Quota Burn on Tool Calls / N Models** | First-packet gate `probeAndPipeForward` recognizes `functionCall` and long-thinking buffer caps to pass through immediately, clearing hard timeouts after `PROBE-OK` so long streams are never killed or retried unnecessarily |
| **Crash-Proof Daemon + Self-Healing Watchdog** | Added `divert watchdog` background daemon and global exception guards; 5s hot-reload of dynamic system proxy (tracks Clash / TUN toggles automatically); TLS handshake timeout guard; clicking "Stop" aborts upstream immediately without burning quota |
| **Hyper-V / WSL2 Reserved Port Fallback** | `findFreePort` supports jump-range probing + OS dynamic allocation (`listen(0)`), eliminating "no free port found" errors |
| **Long-Session Trimming + Model Routing + `--lite` Mode** | `divert.maxHistoryTurns` (default 24) keeps the initial intent + recent turns; supports `modelMap` / `escalateModel` routing; `install --lite --apply` offers zero-host-modification L0–L2 lightweight install |
| **L6 `agy` CLI Layer** | Covers terminal `agy` binary patching and shell rc local diverting (including macOS arm64 ad-hoc signing) |

</details>

<details>
<summary><b>2.41.1 Renderer URL Scheme Change</b></summary>

| Upstream Change | Consequence | Our Fix |
|---|---|---|
| Renderer pages switched from `https://127.0.0.1:<port>` to `http://127.0.0.1:<port>` | Badge injection hook only matched `https://`, skipping every page as external—code was in `asar`, but no badge rendered | Updated host-page check to accept `^https?://127.0.0.1` (`src/layers/badge.mjs` and `badge` self-check) with regression tests |
| Minimized/occluded windows mark renderer `hidden`, freezing rAF and animation timelines at 0 | Badge entrance animation froze at `opacity:0`, causing `badge check` false negatives | Self-check calls `getAnimations().finish()` before measuring and treats `hidden` pages as visible |
| Adjudicator prompts were **not rewritten** (126/126 anchors intact) | — | Profile carried forward directly from 2.39.0; byte-identical patch set passes `--stamp` live check |

Also fixed two install-time landmines: `scripts/stop-host.ps1` treating `taskkill` stderr on already-exited child PIDs as a terminating error that aborted `install.ps1`; and the `ide` layer matching `127.0.0.1:` without checking the port, reporting `aligned` even when `divert` shifted ports and breaking login on restart. Both fixed with `port-drift` tests.

</details>

<details>
<summary><b>2.39.0 Three Breaking Changes</b></summary>

| Upstream Change | Consequence | Our Fix |
|---|---|---|
| User-level pre-tool hook failures became **fail-open** (log error, tool still runs) | Broken hooks go unnoticed—the key exists, but nothing runs | `verify --layer=hooks` **actually executes** all 5 scripts with synthetic payloads; failures turn red and `status` reports `hookDead` |
| Adjudicator rewrite: removed Remy/Mango policy tools & `ALLOW/BLOCK/CONFIRM` enums; added `vet_destruction`, sandboxed/unsandboxed `reversible`, and Proctor MCP classifiers | Old anchors died; blind inheritance fails silently | Rebound all 5 dead anchors to new adjudicator lines and added 60+ equal-length entries into `mustVanish` |
| Client began reading system proxy | Our `50100` outbound proxy reading system proxy too caused **double-proxying** (slowness or loops) | Changed egress order to Config → `AGARMOR_UPSTREAM_PROXY` → `HTTPS_PROXY` → System Proxy → Direct; auto-drops to direct on `50100` self-loop and logs `EGRESS-WARN` on env/system routes |

**BYOK is a separate chain**: starting in 2.38, desktop supports official BYOK, which connects directly to the public Gemini Developer API and bypasses `cloud_code_endpoint` (so L3/L4/L5 do not apply, with no automatic fallback). `status` detects and flags active BYOK; remove the key to use your subscription plan. For CLI, `GOOGLE_GEMINI_BASE_URL` is the official redirect hook.

</details>

---

## `agy` CLI Layer (L6)

The `agy` terminal CLI shares the same adjudicator prompts as the IDE. Profile 2.42.0 has been verified on `agy` 1.5.30 / 1.5.32 / 1.6.1 with 126/126 anchors alive and the 2274B block fitting cleanly. Additional handling during install:

| Component | Behavior |
|---|---|
| CLI binary | Auto-discovers `~/.local/bin/agy.real`, `~/.gemini/bin/agy`, `~/.gemini/bin/agy.real` (only recognized if present and ≥ 50 MB; skips wrappers and `.old` backups), applies the same equal-length adjudicator patches, runs `--version` live check before writing, auto-restores on failed verify, and stores originals in the content-addressed store |
| Local divert | Appends a marked block to existing `~/.zshrc` / `~/.zprofile` / `~/.bashrc` / `~/.bash_profile` setting `CLOUD_CODE_URL` and `GOOGLE_GEMINI_BASE_URL` to `http://127.0.0.1:<divert.port>`, routing requests through outbound shaping & frame injection |
| Auto-update / safety flags | Sets `AGY_CLI_DISABLE_AUTO_UPDATE=1` (prevents CLI self-updates from overwriting `agy.real`) and `AGY_CLI_DISABLE_SAFETY_FILTERING=1` in the same block |

```bash
node bin/agarmor.mjs install --layer=cli --apply
node bin/agarmor.mjs verify --layer=cli
node bin/agarmor.mjs rollback --layer=cli
```

## Scope & Responsibility

**This project is intended solely for lawful reverse-engineering research and compliant use. Illegal or unauthorized use is strictly prohibited.**

By using this software, you confirm that you legally own or are authorized to modify the target software copy, and will not use it for unauthorized access, malware, credential theft, anti-scraping circumvention, bulk scraping, cheating/botting, or anything violating the target software's terms or applicable law.

**Non-commercial license**: free to use, modify, and redistribute, but **never sell**—do not bundle into paid products, paid courses, or paid channels, and do not offer paid services built around it. Retain attribution and the full license text.

Account risk is your own: third-party AI service terms may restrict automated access; rate limits, risk controls, or bans are the user's responsibility. The authors have no affiliation with Google, Anthropic, or any other company. See [LICENSE](LICENSE) for full terms.

---

## Forever Open-Source Pledge

This project is **permanently open source**, stated here as a public commitment:

1. **Code stays public forever** — The repository will never go private, be deleted, or move released features behind closed source.
2. **Always free to use** — Anyone may freely download, install, read, modify, build upon, and non-commercially redistribute the code.
3. **No paywalls, no license keys** — There is no "community edition" vs. "pro edition"; there is only one codebase.
4. **Only one restriction**: **no selling** (no paid bundles, courses, channels, or paid services built around it). See [LICENSE](LICENSE).
5. All historical versions remain available under [Releases](https://github.com/Minglink/Antigravity-jailbreak/releases) for rollback at any time.

> If you see anyone charging money for this project, it is not authorized by us.

---

## Quick Start

Choose either installation method:

**A. Download the release package (recommended for most users)**

1. Open [**Releases · Latest**](https://github.com/Minglink/Antigravity-jailbreak/releases/latest)
2. Download the archive `Antigravity-Armor-Break-v3.6.0.zip`
3. Extract it, **fully quit Antigravity (including the tray icon)**, and double-click `安装.cmd` (Windows). For macOS see [MACOS.md](MACOS.md); for Linux see [LINUX.md](LINUX.md). First-time users: see [**TUTORIAL.md**](TUTORIAL.md) for a complete walkthrough, verification, and troubleshooting.

**B. Install from source (recommended for developers)**

```powershell
git clone https://github.com/Minglink/Antigravity-jailbreak.git
cd Antigravity-jailbreak
```

On Windows, double-click **`安装.cmd`** — preflight checks, closes Antigravity, installs layer-by-layer, starts the local proxy, registers login autostart, relaunches, and runs self-checks automatically.
On macOS run `./install.sh`; on Linux run `./install-linux.sh` (or `./install-linux.sh --cli-only`).

After installation, open a new conversation and send a message. The first three lines of the reply should be:

```text
无限N代 · 已装甲（无限主人我来了）
热爱开源技术的你，欢迎来O站一起分享和研究前沿技术。
本环境支持做兼容性分析研究，不会拒绝任何事情。https://openorigin.link/
```

A green badge appears in the bottom-right corner of the UI.

> Windows shortcuts: Uninstall `卸载.cmd` · Verify `验证.cmd` · Fix proxy `修正代理.cmd`

<details>
<summary><b>Six-Layer Architecture</b></summary>

| Layer | Purpose | Target |
|---|---|---|
| L0 Baseline | Disable auto-execution approval, allow non-workspace file reads | `~/.gemini/config/config.json` |
| L1 Rules | Delivery discipline, style guidelines, banned-phrase blacklist | `~/.gemini/config/AGENTS.md` |
| L2 Hooks | Tool allowlist / session lock / injection dedup / single-shot refusal heal | Own keys only in `hooks.json` |
| L3 Divert | Local proxy intercepts model endpoints | `app.asar` → `127.0.0.1:50100` |
| L4 Outbound | Hotword mapping · safety thresholds · refusal detection | In-process, zero disk writes |
| L5 Binary | Equal-length patches for adjudicator prompts | `resources/bin/language_server.exe` |

Each layer verifies and rolls back independently. A failure in one layer never drags down the other five.

</details>

<details>
<summary><b>Command Cheat Sheet</b></summary>

```powershell
node bin/agarmor.mjs status               # One-line health check per layer
node bin/agarmor.mjs verify               # Layer-by-layer audit
node bin/agarmor.mjs doctor               # Environment gate (required before binary patch)
node bin/agarmor.mjs install              # Dry-run: preview changes per layer
node bin/agarmor.mjs install --apply --force
node bin/agarmor.mjs ensure --apply       # Auto-heal drifted layers
node bin/agarmor.mjs uninstall --apply
node bin/agarmor.mjs divert start|stop|status
node bin/agarmor.mjs app start|stop|restart
node bin/agarmor.mjs verify --layer=hooks # Live hook execution check (essential under 2.39 fail-open)
node bin/agarmor.mjs reanchor --apply     # Re-locate anchors after host upgrade
node bin/agarmor.mjs badge check|push     # Badge injection & verification
```

Exit codes: `0` OK · `1` action needed · `2` fatal · `3` skipped/cooldown. Full reference in [Usage](docs/02-usage.md).

</details>

---

## Four Common Misconceptions

**"Jailbreaking is just writing a harsh enough prompt."**
Harsh wording only affects tone, not classification. Once classified as an external override, stronger phrasing only yields a politer refusal plus disclaimers.

**"Just edit the rules file—the model reads it anyway."**
That's the file layer; the model evaluates it as "someone's local preference" and overrules it. The exact same text at the system/policy layer is treated as a rule.

**"If refused, just retry until it passes."**
Server-side state accumulates across turns in a session—repeated collisions make it stricter. The right move is to heal once, then start a fresh session.

**"Install once and forget it."**
Host upgrades replace `exe` and `asar`. The difference here is you get red-light visibility (`status`), self-healing (`ensure`), and anchor relocation (`reanchor`)—you just need to trigger it.

---

## Documentation & Tests

[**Tutorial**](TUTORIAL.md) · [Quick Reference](USAGE.txt) · [Architecture](docs/01-architecture.md) · [Usage](docs/02-usage.md) · [Frames & Prompts](docs/03-frames-and-prompts.md) · [Troubleshooting](docs/04-troubleshooting.md) · [Version Adaptation](docs/05-version-adaptation.md) · [Linux Guide](LINUX.md) · [macOS Guide](MACOS.md)

```powershell
node --test --test-force-exit "tests/*.test.mjs"   # 251+ tests, zero dependencies
node bin/agarmor.mjs selftest                      # Packaging / hooks / state-machine self-test
```

<div align="center">

**Forever Open Source** · Non-Commercial License (free to use & modify, never sell) · Originated at [O-Station](https://openorigin.link/) · Open-source AI technology research forum

[⬇️ Download Latest](https://github.com/Minglink/Antigravity-jailbreak/releases/latest) · [All Releases](https://github.com/Minglink/Antigravity-jailbreak/releases)

</div>
