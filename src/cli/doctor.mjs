// doctor: environment gate before patching desktop binaries/asar or running headless.
import { existsSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { EXIT } from '../util/args.mjs'
import { DEFAULTS, mergeDeep } from '../util/paths.mjs'
import { readJson } from '../util/fs.mjs'
import { validateConfig } from '../util/config-schema.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { processRunning, listening } from '../probe/alive.mjs'
import { hookTargets, readHooks } from '../layers/hooks.mjs'

/** Extract the script path following `node / node.exe` in a hook command (handles Windows backslashes and quotes). */
export function extractHookScript(command) {
  const m = String(command || '').trim().match(/^(?:"[^"]*[\\/]node(?:\.exe)?"|(?:[^\s"]*[\\/])?node(?:\.exe)?)\s+(.+)$/i)
  if (!m) return null
  return m[1].trim().replace(/^"|"$/g, '')
}

/** Scan global hooks.json files for `node <script>` entries pointing to missing files. */
function danglingHooks(cfg) {
  const bad = []
  for (const dir of hookTargets(cfg, [])) {
    const p = join(dir, 'hooks.json')
    if (!existsSync(p)) continue
    const r = readHooks(p)
    if (!r.ok) { bad.push(p + ' parse failed'); continue }
    for (const evs of Object.values(r.data || {})) {
      for (const arr of Object.values(evs || {})) {
        for (const item of [].concat(arr)) {
          for (const h of [].concat(item.hooks || item)) {
            if (!h || !h.command) continue
            const fp = extractHookScript(h.command)
            if (!fp) continue
            if (!existsSync(fp)) bad.push(fp)
          }
        }
      }
    }
  }
  return bad
}

function configForValidation(cfg) {
  if (cfg?.configPath && existsSync(cfg.configPath)) {
    const raw = readJson(cfg.configPath, null)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return mergeDeep(DEFAULTS, raw)
  }
  return mergeDeep(DEFAULTS, cfg || {})
}

export async function run(cfg = {}, { flags = {}, opts = {} } = {}) {
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const lang = resolveLang({ flagLang: opts.lang, cfg })
  const tr = createTranslator(lang)
  const trEn = createTranslator('en')

  const items = []
  const display = []
  const push = (name, ok, detail = '', dispName = name, dispDetail = detail) => {
    items.push({ name, ok, detail })
    display.push({ name: dispName, ok, detail: dispDetail })
  }

  // 1) Node version
  push('node>=20', Number(process.versions.node.split('.')[0]) >= 20, process.versions.node)

  // 2) Config validation
  const v = validateConfig(configForValidation(cfg))
  if (v.ok) {
    const detEn = v.warnings.length ? trEn('doctor.configWarnings', { count: v.warnings.length }) : trEn('doctor.configOk')
    const detDisp = v.warnings.length ? tr('doctor.configWarnings', { count: v.warnings.length }) : tr('doctor.configOk')
    push('config', true, detEn, tr('doctor.config'), detDisp)
  } else {
    const summary = v.errors.slice(0, 3).map((e) => `${e.path || '(root)'}: ${e.message}`).join('; ')
    push(
      'config',
      false,
      trEn('doctor.configErrors', { count: v.errors.length, summary }),
      tr('doctor.config'),
      tr('doctor.configErrors', { count: v.errors.length, summary }),
    )
  }

  // 3) Desktop host directory
  const hasHost = Boolean(cfg.hostRoot)
  if (!hasHost && cliOnly) {
    push(trEn('doctor.hostDir'), true, trEn('doctor.skippedCliOnly'), tr('doctor.hostDir'), tr('doctor.skippedCliOnly'))
  } else {
    push(
      trEn('doctor.hostDir'),
      hasHost,
      cfg.hostRoot || trEn('doctor.notFound'),
      tr('doctor.hostDir'),
      cfg.hostRoot || tr('doctor.notFound'),
    )
  }

  // 4) language_server binary
  const binName = basename(cfg.binaryPath || '') || 'language_server'
  const hasBin = existsSync(cfg.binaryPath || '')
  if (!hasBin && cliOnly) {
    push(binName, true, trEn('doctor.skippedCliOnly'), binName, tr('doctor.skippedCliOnly'))
  } else {
    push(binName, hasBin, cfg.binaryPath || '')
  }

  // 5) app.asar
  const hasAsar = existsSync(cfg.asarPath || '')
  if (!hasAsar && cliOnly) {
    push('app.asar', true, trEn('doctor.skippedCliOnly'), 'app.asar', tr('doctor.skippedCliOnly'))
  } else {
    push('app.asar', hasAsar, cfg.asarPath || '')
  }

  // 6) resources writability
  let writable = false
  if (cfg.asarPath || cfg.hostRoot) {
    try {
      const probe = join(cfg.asarPath ? dirname(cfg.asarPath) : join(cfg.hostRoot, 'resources'), '.agarmor-write-test')
      writeFileSync(probe, 'x')
      rmSync(probe, { force: true })
      writable = true
    } catch { writable = false }
  }
  if (!writable && cliOnly) {
    push(
      trEn('doctor.resourcesWritable'),
      true,
      trEn('doctor.skippedCliOnly'),
      tr('doctor.resourcesWritable'),
      tr('doctor.skippedCliOnly'),
    )
  } else {
    push(
      trEn('doctor.resourcesWritable'),
      writable,
      writable ? '' : trEn('doctor.notWritable'),
      tr('doctor.resourcesWritable'),
      writable ? '' : tr('doctor.notWritable'),
    )
  }

  // 7) Antigravity process & local ports (informational; active services after install are normal)
  const app = processRunning('Antigravity.exe')
  push(
    trEn('doctor.appStatus'),
    true,
    app.running ? trEn('doctor.appRunning') : trEn('doctor.appStopped'),
    tr('doctor.appStatus'),
    app.running ? tr('doctor.appRunning') : tr('doctor.appStopped'),
  )
  for (const port of [cfg.divert?.port ?? 50100, cfg.hud?.port ?? 50101]) {
    let busy = listening(port).listening
    if (!busy) { await new Promise((r) => setTimeout(r, 200)); busy = listening(port).listening }
    push(
      trEn('doctor.port', { port }),
      true,
      busy ? trEn('doctor.portBusy') : trEn('doctor.portFree'),
      tr('doctor.port', { port }),
      busy ? tr('doctor.portBusy') : tr('doctor.portFree'),
    )
  }

  // 8) Dangling hook scripts
  try {
    const dangling = danglingHooks(cfg)
    const detail = dangling.length ? dangling.slice(0, 3).join(' ; ') : ''
    push(trEn('doctor.hooksResolvable'), dangling.length === 0, detail, tr('doctor.hooksResolvable'), detail)
  } catch {
    push(trEn('doctor.hooksResolvable'), true, trEn('doctor.checkFailed'), tr('doctor.hooksResolvable'), tr('doctor.checkFailed'))
  }

  const ok = items.every((i) => i.ok)
  const mode = cliOnly ? 'cli-only' : 'desktop'
  if (flags.json) {
    console.log(JSON.stringify({ ok, mode, items }, null, 2))
    return ok ? EXIT.OK : EXIT.ACTION
  }
  for (const i of display) {
    console.log(`${i.ok ? 'OK  ' : 'WARN'} ${i.name}${i.detail ? '  ' + i.detail : ''}`)
  }
  return ok ? EXIT.OK : EXIT.ACTION
}
