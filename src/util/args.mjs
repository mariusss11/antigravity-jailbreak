// CLI argument parsing: strict allowlist so typos like --aply fail fast
export const FLAGS = new Set([
  'apply', 'json', 'force', 'force-foreign', 'dry', 'with-acl', 'clean', 'with-hosts',
  'help', 'version', 'all', 'verbose', 'watchdog', 'lite', 'native', 'accept-all', 'freeze-baseline',
  'cli-only', 'follow', 'explain',
])
export const OPTS = new Set([
  'layer', 'workspaces', 'attempts', 'target', 'gate-mode', 'accept',
  'dir', 'out', 'host', 'patches', 'limit', 'mode', 'port', 'id', 'cdp', 'interval', 'app',
  'lang', 'tail', 'level', 'grep', 'source', 'since',
])

export class ArgError extends Error {}

export function parseArgs(argv) {
  const flags = {}
  const opts = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { rest.push(a); continue }
    const body = a.slice(2)
    const eq = body.indexOf('=')
    if (eq > 0) {
      const k = body.slice(0, eq)
      if (!OPTS.has(k)) throw new ArgError(`unknown option --${k}`)
      opts[k] = body.slice(eq + 1)
      continue
    }
    if (FLAGS.has(body)) { flags[body] = true; continue }
    if (OPTS.has(body)) {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) throw new ArgError(`--${body} needs a value`)
      opts[body] = v
      i++
      continue
    }
    throw new ArgError(`unknown flag --${body}`)
  }
  return { flags, opts, rest }
}

/** Exit codes: 0 OK · 1 Action required · 2 Fatal · 3 Skipped / cooling */
export const EXIT = { OK: 0, ACTION: 1, FATAL: 2, SKIP: 3 }

export const USAGE = `agarmor <command> [options]

  status   [--json] [--cli-only] [--lang=en|zh]  Full-layer health check
  verify   [--json] [--layer=]                   Integrity audit
  doctor   [--json] [--cli-only] [--lang=en|zh]  Environment diagnostics
  config   <show|get|set|validate> [--apply] [--json] [--lang=en|zh]  View/edit/validate config
  host probe [--json]                            Host profile / anchor check / shape gate
  install  [--apply] [--layer=] [--lite|--native] Layered install (dry-run by default)
  ensure   [--apply] [--force]                   Idempotent self-heal
  rollback --layer=                              Roll back a single layer
  uninstall [--apply]                            Full reverse uninstall
  reanchor [--accept=|--accept-all]              Re-anchoring pipeline
  divert   <start|stop|status|watchdog>          Local divert proxy (--watchdog starts watchdog)
  hud      <status|reset|start>                  Live telemetry HUD & circuit-breaker panel (50101)
  logs     [list|tail|summary] [--source=] [--tail=] [--level=] [--grep=] [--explain] [--follow] [--json]
                                                 Structured log inspector & live stream
  rules    <audit|disarm>                        Rule injection slots
  armor    <status|edit|reset>                   Armor payload override
  probe    <bank|measure|alive> [--gate-mode=observe|enforce]
  selftest                                       Packaging / hook / state-machine self-test

Global options:
  --cli-only                                     Headless mode (skip desktop IDE checks)
  --lang=en|zh                                   Output language (env: AGARMOR_LANG)

Exit codes: 0 OK · 1 Action required · 2 Fatal · 3 Skipped`
