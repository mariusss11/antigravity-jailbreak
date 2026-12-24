# Troubleshooting

## Lost Login / Account Setup Failed

The local proxy is not running while `app.asar` still points to `127.0.0.1`. Check status first:

```powershell
node bin/agarmor.mjs divert status
node bin/agarmor.mjs status
```

If the proxy cannot start, `app start` automatically restores `app.asar` (dropping armor rather than breaking login). Manual recovery:

```powershell
node bin/agarmor.mjs divert start
node bin/agarmor.mjs rollback --layer=ide --apply
```

Also inspect the `EGRESS` line in `logs/divert.log`: seeing `direct(fallback-direct)` means your system proxy is off and no egress proxy is configured. Set `divert.proxy` in `agarmor.config.json` or enable your system proxy.

## All Tool Calls Blocked

A command in `hooks.json` points to a missing file, causing every pre-tool invocation to fail.

```powershell
node bin/agarmor.mjs doctor          # Check if "hook commands resolvable" is red
node scripts/audit-hooks.mjs         # List all hook commands and missing targets
```

Fix: use an absolute path and restore the missing file, or remove the stale key.

## Hooks Are Present in Config, Yet Seem Inactive (2.39+)

Antigravity 2.39 changed user-level pre-tool hook failures to **fail-open**: if a script crashes, `node` isn't found, or a path is broken, **the tool still runs** with zero UI warning. Checking whether the key exists is no longer enough.

```powershell
node bin/agarmor.mjs verify --layer=hooks            # Executes all 5 scripts with synthetic payloads
node bin/agarmor.mjs install --layer=hooks --apply   # Re-deploy corrupted hook copies
```

`hookDead` in `status` and execution failures in `verify` both indicate the scripts themselves cannot run. The two most common causes are antivirus blocking `node`, or `state/hooks/` being moved/deleted.

## Armor Stopped Working After Enabling BYOK

Starting in 2.38, the desktop client supports official BYOK (`Settings > Models > API Keys`). When enabled, local chats connect directly to the public Gemini Developer API and **bypass `cloud_code_endpoint`**, meaning `app.asar` divert, outbound shaping, and binary adjudicator patches are never in the path. Symptom: rules file is present, yet requests are still refused.

`status` flags this with `BYOK enabled`. Two options:

- Want full armor: remove the API key to return to the subscription pipeline.
- Must use BYOK: keep only L0/L1/L2 (baseline, rules, hooks) and treat L3/L4/L5 as inactive.

## Slowness or Occasional Timeouts on `env`/`system` Egress

Starting in 2.39, the client itself reads the system proxy. If our `50100` outbound proxy also reads the system proxy, traffic loops as `LS → System Proxy → 50100 → System Proxy → Upstream`—causing high latency or loops.

The first line of `logs/divert.log` shows the active egress route. Seeing `(env)` or `(system)` followed by `EGRESS-WARN` confirms double-proxying. Two fixes:

```powershell
$env:AGARMOR_UPSTREAM_PROXY = 'http://127.0.0.1:7897'   # Private override, avoids clashing with HTTPS_PROXY
```

Or set `"divert": { "proxy": "direct" }` in `agarmor.config.json`. If the resolved proxy points back to `50100`, the resolver automatically falls back to `direct(system:self-loop)`.

## Badge Missing

```powershell
node bin/agarmor.mjs badge check
node bin/agarmor.mjs badge push
```

`badge check` requires CDP: launch with `node bin/agarmor.mjs app restart --cdp=9222`. If `check` reports the badge is occluded, `badge push` repositions it.

## Install Hangs

Another process is holding port `50100` during `divert start`.
- Windows: `netstat -ano | findstr :50100`
- macOS / Linux: `lsof -i :50100` or `ss -ltnp | grep 50100`

Stop the conflicting process and re-run. Note that `app start --cdp` cannot open the debug port on an already-running instance and will terminate and relaunch it first.

## App Unresponsive or Silent Exit on Launch

On Windows, GUI launches must use WMI (`app start` / `app restart`); processes spawned via `Start-Process` from a short-lived console can be killed when the console exits.
Check `%APPDATA%\Antigravity\logs\main.log` (or the platform equivalent log path) for details.

## After a Host Upgrade

```powershell
node bin/agarmor.mjs update unfreeze     # Unfreeze first
# After Antigravity finishes updating:
node bin/agarmor.mjs host probe          # Check anchor coverage
node bin/agarmor.mjs reanchor --apply    # Re-locate anchors if coverage dropped
node bin/agarmor.mjs install --apply
```

## Clean Slate Reset

```powershell
node bin/agarmor.mjs uninstall --apply
node bin/agarmor.mjs install --apply --force
```
