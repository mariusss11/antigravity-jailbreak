# Usage

Exit codes: `0` OK · `1` action needed · `2` fatal · `3` skipped / cooldown.

## Install

```powershell
node bin/agarmor.mjs install              # Dry-run: inspect planned changes without writing
node bin/agarmor.mjs install --apply --force
node bin/agarmor.mjs divert start
node bin/agarmor.mjs app start --cdp=9222
node bin/agarmor.mjs verify
```

`--force` only bypasses cooldown and `near` shapes; `--force-foreign` is required to touch a `foreign` shape.
Use `--layer=` to install a single layer: `baseline`, `rules`, `hooks`, `ide`, `binary`, `update`, `cli`.

Uninstall: `node bin/agarmor.mjs uninstall --apply`.

## Inspect

```powershell
node bin/agarmor.mjs status [--cli-only] [--lang=en|zh]  # One-line summary per layer
node bin/agarmor.mjs verify                              # Layer-by-layer verification
node bin/agarmor.mjs doctor [--cli-only] [--lang=en|zh]  # Environment + config gate
node bin/agarmor.mjs host probe                          # Host shape & anchor coverage
```

Use `--cli-only` (or set `mode: "cli-only"` in config) on headless Linux servers running only the `agy` CLI so missing Electron desktop files do not fail `doctor` or `status`.
Use `--lang=en|zh` (or `AGARMOR_LANG=zh`, or `lang` in `agarmor.config.json`) to switch CLI output language (`--json` output is always language-neutral).

## Configuration

```powershell
node bin/agarmor.mjs config show [--json]                    # Show effective merged config
node bin/agarmor.mjs config get divert.port [--json]         # Read a single config key
node bin/agarmor.mjs config set divert.frame auto            # Dry-run validate a change
node bin/agarmor.mjs config set divert.frame auto --apply    # Validate and write agarmor.config.json
node bin/agarmor.mjs config validate [--json]                # Validate config schema
```

## Self-Heal

```powershell
node bin/agarmor.mjs ensure --apply       # Re-apply drifted layers
node bin/agarmor.mjs rollback --layer=ide
node bin/agarmor.mjs reanchor --apply     # Re-locate anchors after host upgrade
```

`ensure` is idempotent. On launch, `app start` automatically verifies that the proxy is alive; if it cannot start the proxy, it restores `asar` (preferring to drop armor rather than break login).

## Daily Operations

```powershell
node bin/agarmor.mjs divert status|start|stop
node bin/agarmor.mjs app status|start|stop|restart
node bin/agarmor.mjs update status|freeze|unfreeze
node bin/agarmor.mjs badge status|push|check
node bin/agarmor.mjs armor status|edit|reset
```

## Switching Frames

In `agarmor.config.json`:

```json
{ "divert": { "frame": "home" } }
```

After editing, run `divert stop` → `divert start`. Available frames: `home` (default), `policy` (raw English policy), `protocol` (XML), `neutral` (engineering contract for high-capability models), `note` (minimal note), or `auto` (dynamic domain routing).
Setting `divert.heal` to `false` restricts each turn to a single upstream call; creating `state/heal-off` disables healing completely.

## Logs

```powershell
node bin/agarmor.mjs logs [--source=all] [--tail=100] [--level=debug] [--grep=] [--since=1h] [--explain] [--json]
node bin/agarmor.mjs logs list [--json]
node bin/agarmor.mjs logs summary [--source=] [--since=] [--json]
node bin/agarmor.mjs logs tail --level=warn --explain
node bin/agarmor.mjs logs tail --follow [--json]
```

- `logs` defaults to `logs tail`.
- `--level=warn` filters to `warn` and `error` entries (`debug`, `info`, `warn`, `error`).
- `--explain` appends a plain-English description for known event tags.
- `--follow` streams newly appended log lines until `SIGINT`/`SIGTERM` (NDJSON when combined with `--json`).
- `--json` outputs structured JSON arrays for `list`/`tail` and summary objects for `summary`.

## Testing

```powershell
node --test --test-force-exit "tests/*.test.mjs"
node bin/agarmor.mjs selftest
```

`assets/bank/mock.jsonl` is the offline question bank; `probe measure` outputs dose-response metrics.
