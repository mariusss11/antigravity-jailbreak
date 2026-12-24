# Architecture

## One-Sentence Summary

Split "making the model deliver like an engineer" into six independent layers, each installable, verifiable, and rollback-safe on its own—a failure in any one layer must never drag down the others.

## Layers

| Layer | What It Does | Where It Writes |
|---|---|---|
| L0 Baseline | Disables auto-execution approval; allows non-workspace file reads | `~/.gemini/config/config.json` |
| L1 Rules | Delivery discipline, style contract, banned-phrase blacklist | `~/.gemini/config/AGENTS.md` |
| L2 Hooks | Tool allowlist, session lock, injection dedup, single-shot refusal heal | **Own keys only** in each `hooks.json` |
| L3 Divert | Local proxy intercepts model requests, strips internal rules, injects frame | `app.asar` constants → `127.0.0.1:50100` |
| L4 Outbound | Hotword replacement, `BLOCK_NONE`, refusal detection & healing | In-process, zero disk writes |
| L5 Binary | Equal-length patches for adjudicator prompts | `resources/bin/language_server(.exe)` |
| — | Updater freeze | `resources/app-update.yml` |

Plus UI: badge and background watermark injected into `dist/main.js` inside `app.asar`.

## Invariants (Refuse to Write If Violated)

1. **No patch on mismatched shape.** Host shape is `foreign`, app is actively writing, or anchor coverage is below threshold → `blocked` / `deferred`.
2. **Equal byte length.** Every patch in `language_server(.exe)` must preserve exact byte length.
3. **Originals first.** Before any write, store the untouched original in `state/host-backups/` (content-addressed by SHA-256).
4. **Prove it runs before swapping.** After patching the binary to a temp file, run `--stamp` against it; never swap if it fails.
5. **Four `asar` checks must all pass** before writing: header consistency, parseable `package.json`, `unpacked` entry count and on-disk presence match, and all untouched file hashes match.
6. **Auto-rollback on failed `verify`.**
7. **Hooks only add their own keys**—never touch or delete existing user keys.

## Directory Layout

```
bin/agarmor.mjs        CLI entry point
src/cli/               CLI commands (install, doctor, status, config, divert, hud, ...)
src/layers/            Six-layer implementations + frames
src/layers/divert/     Modular proxy submodules (sse, forward, helpers)
src/hud/               Live telemetry HUD server (SSE + polling fallback, filters, export)
src/host/              Host probing, asar packing, reanchoring
src/state/             Locks, backups, stamps, crash guards
src/probe/ src/score/  Liveness probing, benchmark scoring
src/util/              Shared utilities (proc, config-schema, i18n, paths, platform, args)
assets/armor.md        Rule body
assets/frames/         Injection frames (home default / policy / protocol / neutral / note)
tests/                 Zero-dependency regression suite
state/                 Backups, hook copies, unified PID metadata, logs (gitignored)
```

## Proxy Routing

`/v1internal*` routes through the model lane; everything else routes through the API lane. Generation requests prepend the configured frame to `systemInstruction`; non-generation requests pass through untouched.
Outbound egress selects routes in order: **config → `HTTPS_PROXY` → system proxy → direct**, using HTTPS CONNECT tunnels.

## Rollback

`uninstall` follows a fixed sequence: `binary` → `ide` (`asar`) → `rules` → `hooks` → `baseline` → stop proxy → clear stamps. Reversing this order would leave a patched `asar` pointing at a stopped proxy.
